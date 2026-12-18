import { App, TFile } from "obsidian";
import { parseDailyNoteToMemos, parseYearlyNoteToMemos } from "./parser";
import type { MemoEntry } from "../../types";

export async function loadMemosFromDailyNotes(
	app: App,
	dailyNotesFolder: string,
	timestampFormat: string,
	memoReadMode: "all" | "daily" | "yearly",
	memoReadHeading: string,
	excludedFilePath?: string,
): Promise<MemoEntry[]> {
	const files = app.vault
		.getMarkdownFiles()
		.filter((file) => isMemoStoreFile(file, dailyNotesFolder, memoReadMode))
		.filter((file) => !excludedFilePath || file.path !== excludedFilePath);

	const results = await Promise.allSettled(
		files.map(async (file) => {
			const content = await app.vault.cachedRead(file);
			if (isYearlyFile(file)) {
				return parseYearlyNoteToMemos(file, content, timestampFormat);
			}
			return parseDailyNoteToMemos(file, content, timestampFormat, memoReadHeading);
		}),
	);

	return results
		.filter((result): result is PromiseFulfilledResult<MemoEntry[]> => result.status === "fulfilled")
		.flatMap((result) => result.value);
}

function isMemoStoreFile(file: TFile, dailyNotesFolder: string, readMode: "all" | "daily" | "yearly"): boolean {
	return isMemoSourcePath(file.path, dailyNotesFolder, readMode);
}

/** 按路径判断是否为备忘录数据源文件,供 vault 事件过滤复用 */
export function isMemoSourcePath(
	path: string,
	dailyNotesFolder: string,
	readMode: "all" | "daily" | "yearly",
): boolean {
	const normalizedFolder = normalizeFolder(dailyNotesFolder);
	if (normalizedFolder && !path.startsWith(`${normalizedFolder}/`)) {
		return false;
	}
	if (readMode === "all") {
		return true;
	}
	const basename = path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/, "");
	const yearly = /^\d{4}$/.test(basename);
	return readMode === "yearly" ? yearly : !yearly;
}

function isYearlyFile(file: TFile): boolean {
	return /^\d{4}$/.test(file.basename);
}

function normalizeFolder(folder: string): string {
	return folder.trim().replace(/^\/+|\/+$/g, "");
}
