import { TFile } from "obsidian";
import type { MemoEntry } from "../../types";

const DATE_IN_FILE_NAME = /(\d{4})-(\d{2})-(\d{2})/;
const TAG_PATTERN = /(^|\s)#([\p{L}\p{N}_/-]+)/gu;
/** 逐行判定顶层列表项;输入为单行(无换行),不需要多行标志 */
const TOP_LEVEL_LIST_ITEM_PATTERN = /^[-*+]\s+/;
const STATUS_MARKER_PATTERN = /\[(deleted|archived|pinned)::(\d{14})\]/gi;

export type MemoStatusKey = "deleted" | "archived" | "pinned";

export interface MemoStatusState {
	deletedAt: string | null;
	archivedAt: string | null;
	pinnedAt: string | null;
}

export interface MemoBlockRange {
	raw: string;
	start: number;
	end: number;
	line: number;
}

export function parseDailyNoteToMemos(file: TFile, content: string, timestampFormat: string, readHeading?: string): MemoEntry[] {
	const { body: normalizedBody, bodyLineOffset, ranges } = scanNoteBody(content);
	if (!normalizedBody) {
		return [];
	}

	// 指定标题时只保留该标题节内的块;sourceIndex 始终按全文块序号编号,
	// 与 locateMemoBlock 用 getMemoBlockRanges(全文)[sourceIndex] 定位的方式保持一致
	let lineFilter: ((line: number) => boolean) | null = null;
	const headingTrimmed = readHeading?.trim();
	if (headingTrimmed) {
		const section = findHeadingSectionRange(normalizedBody, headingTrimmed);
		if (!section) {
			return [];
		}
		const startLine = countNewlines(normalizedBody.slice(0, section.start));
		const endLine = countNewlines(normalizedBody.slice(0, section.end)) + 1;
		lineFilter = (line) => line >= startLine && line < endLine;
	}

	const fileDayTimestamp = getFileDayTimestamp(file);
	const dayKey = formatDayKey(fileDayTimestamp);
	const memos: MemoEntry[] = [];

	for (let sourceIndex = 0; sourceIndex < ranges.length; sourceIndex++) {
		const block = ranges[sourceIndex];
		if (!block || (lineFilter && !lineFilter(block.line))) {
			continue;
		}

		const parsedBlock = parseMemoBlock(block.raw, timestampFormat);
		if (!parsedBlock) {
			continue;
		}

		memos.push({
			id: `${file.path}::${memos.length}`,
			content: parsedBlock.content,
			sourcePath: file.path,
			sourceBasename: file.basename,
			sourceIndex,
			sourceLine: bodyLineOffset + block.line,
			tags: extractTags(parsedBlock.content),
			createdAt: createMemoTimestamp(fileDayTimestamp, parsedBlock.timestampLabel),
			createdLabel: parsedBlock.timestampLabel,
			updatedAt: file.stat.mtime,
			dayKey,
			deletedAt: parsedBlock.deletedAt,
			archivedAt: parsedBlock.archivedAt,
			pinnedAt: parsedBlock.pinnedAt,
		});
	}

	return memos;
}

const YEARLY_DAY_HEADING = /^## (\d{4})-(\d{2})-(\d{2})/;

export function parseYearlyNoteToMemos(file: TFile, content: string, timestampFormat: string): MemoEntry[] {
	const { body: normalizedBody, bodyLineOffset, ranges } = scanNoteBody(content);
	if (!normalizedBody) {
		return [];
	}

	// 记录每个日期标题所在行(行号相对规范化 body,与 getMemoBlockRanges 的 line 同基准)
	const daySections: Array<{ line: number; dayKey: string; dayTimestamp: number }> = [];
	const lines = normalizedBody.split("\n");
	for (let i = 0; i < lines.length; i++) {
		const headingMatch = lines[i]?.match(YEARLY_DAY_HEADING);
		if (headingMatch) {
			const [, year, month, day] = headingMatch;
			daySections.push({
				line: i,
				dayKey: `${year}-${month}-${day}`,
				dayTimestamp: new Date(`${year}-${month}-${day}T00:00:00`).getTime(),
			});
		}
	}

	const allMemos: MemoEntry[] = [];
	// 块按行号递增,单次扫描即可把块归入所在日期节;sourceIndex 为全文块序号(含无法解析的块)
	let sectionIndex = -1;
	for (let sourceIndex = 0; sourceIndex < ranges.length; sourceIndex++) {
		const block = ranges[sourceIndex];
		if (!block) {
			continue;
		}
		while (sectionIndex + 1 < daySections.length && (daySections[sectionIndex + 1]?.line ?? Infinity) <= block.line) {
			sectionIndex++;
		}
		if (sectionIndex < 0) {
			// 第一个日期标题之前的内容不属于任何一天
			continue;
		}

		const parsedBlock = parseMemoBlock(block.raw, timestampFormat);
		if (!parsedBlock) {
			continue;
		}
		const section = daySections[sectionIndex];
		if (!section) {
			continue;
		}

		allMemos.push({
			id: `${file.path}::${sourceIndex}`,
			content: parsedBlock.content,
			sourcePath: file.path,
			sourceBasename: file.basename,
			sourceIndex,
			sourceLine: bodyLineOffset + block.line,
			tags: extractTags(parsedBlock.content),
			createdAt: createMemoTimestamp(section.dayTimestamp, parsedBlock.timestampLabel),
			createdLabel: parsedBlock.timestampLabel,
			updatedAt: file.stat.mtime,
			dayKey: section.dayKey,
			deletedAt: parsedBlock.deletedAt,
			archivedAt: parsedBlock.archivedAt,
			pinnedAt: parsedBlock.pinnedAt,
		});
	}

	return allMemos;
}

/** frontmatter 起始:`---` 独占首行(允许行尾空白) */
const FRONTMATTER_OPEN_PATTERN = /^---[ \t]*\r?\n/;
/** frontmatter 结束:`---` 独占一行(允许行尾空白);`---xxx` 等不是分隔线 */
const FRONTMATTER_CLOSE_PATTERN = /^---[ \t]*$/m;

/** 返回 frontmatter 结束分隔线之后的字符偏移;没有闭合的 frontmatter 时返回 -1 */
function findFrontmatterEnd(content: string): number {
	const openMatch = FRONTMATTER_OPEN_PATTERN.exec(content);
	if (!openMatch) {
		return -1;
	}
	const bodySearchStart = openMatch[0].length;
	const closeMatch = FRONTMATTER_CLOSE_PATTERN.exec(content.slice(bodySearchStart));
	if (!closeMatch) {
		return -1;
	}
	return bodySearchStart + closeMatch.index + closeMatch[0].length;
}

export function splitFrontmatter(content: string): { frontmatter: string; body: string } {
	const frontmatterEnd = findFrontmatterEnd(content);
	if (frontmatterEnd === -1) {
		return { frontmatter: "", body: content };
	}

	return {
		frontmatter: content.slice(0, frontmatterEnd).trimEnd(),
		body: content.slice(frontmatterEnd).trimStart(),
	};
}

export function getMemoBlockRanges(content: string): MemoBlockRange[] {
	const normalizedBody = splitFrontmatter(content).body.replace(/\r\n/g, "\n").trim();
	if (!normalizedBody) {
		return [];
	}

	const ranges: MemoBlockRange[] = [];
	const lines = normalizedBody.split("\n");
	let offset = 0;
	let lineNumber = 0;
	let currentStart = -1;
	let currentLine = 0;
	let currentLines: string[] = [];

	const flush = (): void => {
		if (currentStart === -1 || !currentLines.length) {
			currentStart = -1;
			currentLines = [];
			return;
		}

		while (currentLines.length) {
			const lastLine = currentLines.at(-1);
			if (lastLine === undefined || lastLine.trim()) {
				break;
			}

			currentLines.pop();
		}

		if (!currentLines.length) {
			currentStart = -1;
			currentLines = [];
			return;
		}

		const raw = currentLines.join("\n");
		ranges.push({
			raw,
			start: currentStart,
			end: currentStart + raw.length,
			line: currentLine,
		});
		currentStart = -1;
		currentLines = [];
	};

	for (const line of lines) {
		const isTopLevelListItem = TOP_LEVEL_LIST_ITEM_PATTERN.test(line);
		const isContinuationLine = currentStart !== -1 && (!line.trim() || /^\s+/.test(line));

		if (isTopLevelListItem) {
			flush();
			currentStart = offset;
			currentLine = lineNumber;
			currentLines = [line];
		} else if (isContinuationLine) {
			currentLines.push(line);
		} else {
			flush();
		}

		offset += line.length + 1;
		lineNumber += 1;
	}

	flush();
	return ranges;
}

export function parseMemoBlock(
	block: string,
	timestampFormat = "HH:mm",
): { timestampLabel: string; content: string } & MemoStatusState | null {
	const trimmed = block.trim();
	if (!trimmed) {
		return null;
	}

	const [firstLine = "", ...restLines] = trimmed.split("\n");
	const markerMatch = firstLine.match(/^[-*+]\s+(.*)$/);
	if (!markerMatch) {
		return null;
	}

	const markerContent = markerMatch[1];
	if (!markerContent) {
		return null;
	}

	const timestampMatch = markerContent.trim().match(createTimestampPattern(timestampFormat));
	if (!timestampMatch) {
		return null;
	}

	const timestampLabel = extractTimestampLabel(timestampMatch.groups, timestampFormat);
	if (!timestampLabel) {
		return null;
	}
	const firstLineContent = timestampMatch.groups?.content?.trimEnd() ?? "";
	const contentLines = [
		firstLineContent,
		...restLines.map((line) => {
			if (!line.trim()) {
				return "";
			}

			return line.replace(/^(?: {2}|\t)/, "").trimEnd();
		}),
	];
	const cleaned = trimEmptyLines(contentLines).join("\n").trim();
	const parsedContent = stripMemoStatusMarkers(cleaned);
	if (!parsedContent.content) {
		return null;
	}

	return {
		timestampLabel,
		content: parsedContent.content,
		deletedAt: parsedContent.deletedAt,
		archivedAt: parsedContent.archivedAt,
		pinnedAt: parsedContent.pinnedAt,
	};
}

export function serializeMemoBlock(
	content: string,
	timestampLabel: string,
	status: Partial<MemoStatusState> = {},
): string {
	const normalizedContent = buildMemoContentWithStatus(content, status);
	const indentedContent = normalizedContent
		.split("\n")
		.map((line) => `  ${line}`)
		.join("\n");

	return `- ${timestampLabel}\n${indentedContent}`;
}

export function buildMemoContentWithStatus(
	content: string,
	status: Partial<MemoStatusState> = {},
): string {
	const normalizedContent = content.replace(/\r\n/g, "\n").trim();
	const markers = buildStatusMarkers(status);
	return [normalizedContent, ...markers].filter(Boolean).join("\n");
}

export function setMemoStatusValue(
	status: MemoStatusState,
	key: MemoStatusKey,
	value: string | null,
): MemoStatusState {
	// 归档与删除状态互斥:开启其中一个时清除另一个
	if (key === "deleted") {
		return {
			deletedAt: value,
			archivedAt: value ? null : status.archivedAt,
			pinnedAt: status.pinnedAt,
		};
	}

	if (key === "archived") {
		return {
			deletedAt: value ? null : status.deletedAt,
			archivedAt: value,
			pinnedAt: status.pinnedAt,
		};
	}

	return {
		deletedAt: status.deletedAt,
		archivedAt: status.archivedAt,
		pinnedAt: value,
	};
}

export function createMemoStatusTimestamp(date: Date = new Date()): string {
	const year = String(date.getFullYear()).padStart(4, "0");
	const month = String(date.getMonth() + 1).padStart(2, "0");
	const day = String(date.getDate()).padStart(2, "0");
	const hours = String(date.getHours()).padStart(2, "0");
	const minutes = String(date.getMinutes()).padStart(2, "0");
	const seconds = String(date.getSeconds()).padStart(2, "0");
	return `${year}${month}${day}${hours}${minutes}${seconds}`;
}

function extractTags(content: string): string[] {
	const tags = new Set<string>();
	for (const match of content.matchAll(TAG_PATTERN)) {
		const tag = match[2];
		if (tag) {
			tags.add(`#${tag}`);
		}
	}

	return [...tags];
}

function stripMemoStatusMarkers(content: string): { content: string } & MemoStatusState {
	const status: MemoStatusState = {
		deletedAt: null,
		archivedAt: null,
		pinnedAt: null,
	};
	const contentWithoutMarkers = content.replace(STATUS_MARKER_PATTERN, (_, rawKey: string, rawValue: string) => {
		const key = rawKey.toLowerCase() as MemoStatusKey;
		if (key === "deleted") {
			status.deletedAt = rawValue;
		}
		if (key === "archived") {
			status.archivedAt = rawValue;
		}
		if (key === "pinned") {
			status.pinnedAt = rawValue;
		}
		return "";
	});

	// 归档与删除状态互斥:旧数据两者同时存在时保留删除状态
	if (status.deletedAt && status.archivedAt) {
		status.archivedAt = null;
	}

	return {
		content: contentWithoutMarkers
			.replace(/[ \t]+\n/g, "\n")
			.replace(/\n{3,}/g, "\n\n")
			.trim(),
		deletedAt: status.deletedAt,
		archivedAt: status.archivedAt,
		pinnedAt: status.pinnedAt,
	};
}

function buildStatusMarkers(status: Partial<MemoStatusState>): string[] {
	const markers: string[] = [];
	if (status.pinnedAt) {
		markers.push(`[pinned::${status.pinnedAt}]`);
	}
	// 归档与删除状态互斥:两者同时存在时只保留删除标记
	if (status.deletedAt) {
		markers.push(`[deleted::${status.deletedAt}]`);
	} else if (status.archivedAt) {
		markers.push(`[archived::${status.archivedAt}]`);
	}
	return markers;
}

function getFileDayTimestamp(file: TFile): number {
	const dateMatch = file.basename.match(DATE_IN_FILE_NAME);
	if (dateMatch) {
		const [, year, month, day] = dateMatch;
		return new Date(`${year}-${month}-${day}T00:00:00`).getTime();
	}

	return file.stat.mtime;
}

function createMemoTimestamp(dayTimestamp: number, timestampLabel: string): number {
	const timeParts = timestampLabel.match(/(\d{1,2})/g)?.map((value) => Number(value)) ?? [];
	const hours = timeParts[0];
	const minutes = timeParts[1] ?? 0;
	const seconds = timeParts[2] ?? 0;
	if (hours === undefined) {
		return dayTimestamp;
	}

	const memoDate = new Date(dayTimestamp);
	memoDate.setHours(hours, minutes, seconds, 0);
	return memoDate.getTime();
}

function formatDayKey(timestamp: number): string {
	const date = new Date(timestamp);
	const year = date.getFullYear();
	const month = String(date.getMonth() + 1).padStart(2, "0");
	const day = String(date.getDate()).padStart(2, "0");
	return `${year}-${month}-${day}`;
}

/** body 首个非空白字符所在行的行号(0 基),用于把块内相对行号换算为文件行号 */
function getBodyLineOffset(content: string): number {
	const normalizedContent = content.replace(/\r\n/g, "\n");
	const frontmatterEnd = findFrontmatterEnd(normalizedContent);
	const bodyStart = frontmatterEnd === -1 ? 0 : frontmatterEnd;
	const bodyWithLeadingWhitespace = normalizedContent.slice(bodyStart);
	const removedPrefixLength = bodyWithLeadingWhitespace.length - bodyWithLeadingWhitespace.trimStart().length;
	return countNewlines(normalizedContent.slice(0, bodyStart + removedPrefixLength));
}

/** 规范化 body(去 frontmatter、统一换行、去首尾空白)及对应的行偏移与 memo 块区间 */
function scanNoteBody(content: string): {
	body: string;
	bodyLineOffset: number;
	ranges: MemoBlockRange[];
} {
	return {
		body: splitFrontmatter(content).body.replace(/\r\n/g, "\n").trim(),
		bodyLineOffset: getBodyLineOffset(content),
		ranges: getMemoBlockRanges(content),
	};
}

function createTimestampPattern(timestampFormat: string): RegExp {
	const normalizedFormat = timestampFormat || "HH:mm";
	const escaped = normalizedFormat.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const pattern = escaped
		.replace(/HH/g, "(?<HH>\\d{1,2})")
		.replace(/mm/g, "(?<mm>\\d{2})")
		.replace(/ss/g, "(?<ss>\\d{2})");
	return new RegExp(`^${pattern}(?:\\s+(?<content>.*))?$`);
}

function extractTimestampLabel(
	groups: Record<string, string> | undefined,
	timestampFormat: string,
): string | null {
	if (!groups) {
		return null;
	}

	const hours = groups.HH;
	const minutes = groups.mm;
	const seconds = groups.ss;
	if (!hours || !minutes) {
		return null;
	}

	return timestampFormat
		.replace(/HH/g, hours.padStart(2, "0"))
		.replace(/mm/g, minutes.padStart(2, "0"))
		.replace(/ss/g, (seconds ?? "00").padStart(2, "0"));
}

function trimEmptyLines(lines: string[]): string[] {
	let start = 0;
	let end = lines.length;

	while (start < end) {
		const currentLine = lines[start];
		if (currentLine === undefined || currentLine.trim()) {
			break;
		}

		start += 1;
	}

	while (end > start) {
		const currentLine = lines[end - 1];
		if (currentLine === undefined || currentLine.trim()) {
			break;
		}

		end -= 1;
	}

	return lines.slice(start, end);
}

function countNewlines(value: string): number {
	if (!value) {
		return 0;
	}

	return value.split("\n").length - 1;
}

/**
 * 在 body 中定位标题节,返回标题行之后的字符区间 [start, end);
 * 节在下一个同级或更高级标题处结束。找不到标题返回 null。
 */
function findHeadingSectionRange(body: string, heading: string): { start: number; end: number } | null {
	const headingLine = heading.startsWith("#") ? heading : `## ${heading}`;
	const headingIndex = body.indexOf(headingLine);
	if (headingIndex === -1) {
		return null;
	}
	const start = headingIndex + headingLine.length;
	const headingLevel = headingLine.match(/^(#{1,6})\s/)?.[1]?.length ?? 2;
	const nextHeadingMatch = body.slice(start).search(new RegExp(`\\n#{1,${headingLevel}} `));
	return { start, end: nextHeadingMatch === -1 ? body.length : start + nextHeadingMatch };
}
