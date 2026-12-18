/**
 * 在 textarea 当前选区插入文本(替换选区内容)。
 *
 * 优先使用 execCommand("insertText"):进入原生撤销栈(Ctrl+Z 可撤销),
 * 且浏览器会自动派发 input 事件;失败时回退 setRangeText + 手动派发 input
 * (setRangeText 不进入撤销栈)。
 */
export function insertTextAtCaret(
	textareaEl: HTMLTextAreaElement,
	text: string,
): void {
	const start = textareaEl.selectionStart ?? textareaEl.value.length;
	const end = textareaEl.selectionEnd ?? start;
	textareaEl.focus();
	textareaEl.setSelectionRange(start, end);
	if (!document.execCommand("insertText", false, text)) {
		textareaEl.setRangeText(text, start, end, "end");
		textareaEl.dispatchEvent(
			new Event("input", { bubbles: true, composed: true }),
		);
	}
}

/** 删除 textarea 中 [start, end) 范围的文本,进入原生撤销栈 */
export function deleteTextRange(
	textareaEl: HTMLTextAreaElement,
	start: number,
	end: number,
): void {
	textareaEl.focus();
	textareaEl.setSelectionRange(start, end);
	if (!document.execCommand("delete")) {
		textareaEl.setRangeText("", start, end, "end");
		textareaEl.dispatchEvent(
			new Event("input", { bubbles: true, composed: true }),
		);
	}
}

/** 匹配列表项行:缩进 + (无序符号 | 有序序号) + 空白 + 可选任务框 + 内容 */
const LIST_ITEM_PATTERN = /^(\s*)(?:([-*+])|(\d{1,3})([.)]))(\s+)(\[[ xX]\]\s+)?(.*)$/;

/** 取选区(或光标所在行)覆盖的行范围 [blockStart, blockEnd),不含末尾换行 */
function getSelectedLineRange(
	value: string,
	selStart: number,
	selEnd: number,
): [number, number] {
	const blockStart = selStart <= 0 ? 0 : value.lastIndexOf("\n", selStart - 1) + 1;
	// 选区终点恰好落在行首时,不包含该行
	const endLimit = selEnd > selStart && value.charAt(selEnd - 1) === "\n"
		? selEnd - 1
		: selEnd;
	const lineEndIndex = value.indexOf("\n", endLimit);
	const blockEnd = lineEndIndex === -1 ? value.length : lineEndIndex;
	return [blockStart, blockEnd];
}

/** Tab/Shift+Tab 调整列表缩进(选中行均为列表项时生效),成功处理返回 true */
function changeListIndent(
	textareaEl: HTMLTextAreaElement,
	outdent: boolean,
): boolean {
	const value = textareaEl.value;
	const selStart = textareaEl.selectionStart ?? 0;
	const selEnd = textareaEl.selectionEnd ?? selStart;
	const [blockStart, blockEnd] = getSelectedLineRange(value, selStart, selEnd);
	const lines = value.slice(blockStart, blockEnd).split("\n");
	if (!lines.every((line) => LIST_ITEM_PATTERN.test(line))) {
		return false;
	}

	const newLines: string[] = [];
	let firstLineDelta = 0;
	let totalDelta = 0;
	lines.forEach((line, index) => {
		if (outdent) {
			// 优先移除一个 Tab,否则移除至多 4 个空格
			const removedLength = line.startsWith("\t")
				? 1
				: Math.min(4, line.match(/^ +/)?.[0].length ?? 0);
			if (index === 0) {
				firstLineDelta = -removedLength;
			}
			totalDelta -= removedLength;
			newLines.push(line.slice(removedLength));
		} else {
			if (index === 0) {
				firstLineDelta = 1;
			}
			totalDelta += 1;
			newLines.push(`\t${line}`);
		}
	});
	if (totalDelta === 0) {
		return false;
	}

	const newBlock = newLines.join("\n");
	textareaEl.focus();
	textareaEl.setSelectionRange(blockStart, blockEnd);
	if (!document.execCommand("insertText", false, newBlock)) {
		textareaEl.setRangeText(newBlock, blockStart, blockEnd, "end");
		textareaEl.dispatchEvent(
			new Event("input", { bubbles: true, composed: true }),
		);
	}
	const nextSelStart = Math.max(blockStart, selStart + firstLineDelta);
	textareaEl.setSelectionRange(nextSelStart, Math.max(nextSelStart, selEnd + totalDelta));
	return true;
}

/**
 * 绑定列表编辑行为:
 * - Enter:自动延续列表(有序序号递增,任务列表延续为未勾选项);
 *   空列表项上回车则移除标记、退出列表;
 * - Backspace:空列表项上删除标记、退出列表(任务项先删除任务框);
 * - Tab / Shift+Tab:缩进/反缩进列表项。
 *
 * 需在建议面板(wikilink/tag)的 keydown 之后绑定,
 * 以便在面板已处理 Enter/Tab(defaultPrevented)时跳过。
 */
export function bindListEditing(textareaEl: HTMLTextAreaElement): void {
	textareaEl.addEventListener("keydown", (event) => {
		if (event.defaultPrevented || event.isComposing) {
			return;
		}
		if (event.ctrlKey || event.metaKey || event.altKey) {
			return;
		}

		if (event.key === "Tab") {
			if (changeListIndent(textareaEl, event.shiftKey)) {
				event.preventDefault();
			}
			return;
		}

		if (event.key !== "Enter" && event.key !== "Backspace") {
			return;
		}

		const value = textareaEl.value;
		const caret = textareaEl.selectionStart ?? value.length;
		// 仅处理折叠选区(有选区时保留原生行为)
		if (caret !== (textareaEl.selectionEnd ?? caret)) {
			return;
		}

		const lineStart = caret <= 0 ? 0 : value.lastIndexOf("\n", caret - 1) + 1;
		const match = value.slice(lineStart, caret).match(LIST_ITEM_PATTERN);
		if (!match) {
			return;
		}

		const [, indent = "", bullet, number, delimiter, , task, content = ""] = match;
		const lineEndIndex = value.indexOf("\n", caret);
		const textAfterCaret = value.slice(caret, lineEndIndex === -1 ? value.length : lineEndIndex);

		if (event.key === "Enter") {
			if (event.shiftKey) {
				return;
			}
			// 空列表项回车:移除标记,退出列表
			if (!task && !content.trim() && !textAfterCaret.trim()) {
				event.preventDefault();
				deleteTextRange(textareaEl, lineStart, caret);
				return;
			}

			event.preventDefault();
			const marker = bullet ?? `${Number(number) + 1}${delimiter ?? "."}`;
			insertTextAtCaret(textareaEl, `\n${indent}${marker} ${task ? "[ ] " : ""}`);
			return;
		}

		// Backspace:空列表项(光标后无内容)删除标记,退出列表
		if (event.shiftKey || content.trim() || textAfterCaret.trim()) {
			return;
		}
		event.preventDefault();
		deleteTextRange(textareaEl, task ? caret - task.length : lineStart, caret);
	});
}
