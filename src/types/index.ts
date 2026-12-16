import type { WechatSettings } from "../wechat/types";

export const VIEW_TYPE_MEMOS = "memos-view";
export const VIEW_TYPE_MEMOS_SIDEBAR = "memos-view-sidebar";

export interface MemosPluginSettings {
	boundFilePath: string;
	displayName: string;
	timestampFormat: string;
	memoStoreMode: "daily" | "yearly";
	memoStoreHeading: string;
	memoReadMode: "all" | "daily" | "yearly";
	memoReadHeading: string;
	shareTitle: string;
	imageEmbedStyle: "wikilink" | "markdown";
	imagePasteTarget: "vault" | "imageHostApi" | "picgoLocal";
	/** 内置图床(PicGo Server 协议)上传接口地址 */
	imageHostApiUrl: string;
	/** 本地 PicGo/PicList 服务器地址(空 POST,由 PicGo 读取剪贴板上传) */
	picgoServerUrl: string;
	wechat: WechatSettings;
}

export interface MemoEntry {
	id: string;
	content: string;
	sourcePath: string;
	sourceBasename: string;
	sourceIndex: number;
	sourceLine: number;
	tags: string[];
	createdAt: number;
	createdLabel: string;
	updatedAt: number;
	dayKey: string;
	deletedAt: string | null;
	archivedAt: string | null;
	pinnedAt: string | null;
}

export interface MemosViewState extends Record<string, unknown> {
	boundFilePath?: string;
}

export interface DailyNotesConfig {
	folder: string;
	format: string;
	template?: string;
}
