import { XMLParser } from "fast-xml-parser";
import type { FeedParseResult, ParsedItem } from "@readly/shared";
import { fnv1a } from "./hash";
import { detectLang, excerptOf, sanitizeFeedHtml, stripHtml } from "./text";

type Node = Record<string, unknown>;

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  textNodeName: "#text",
  trimValues: true,
  parseTagValue: false,
  parseAttributeValue: false,
});

function asArray<T>(v: T | T[] | undefined): T[] {
  if (v === undefined) return [];
  return Array.isArray(v) ? v : [v];
}

function textOf(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "string" || typeof v === "number") return String(v);
  if (typeof v === "object") {
    const node = v as Node;
    if ("#text" in node) return String(node["#text"]);
  }
  return "";
}

function attrOf(v: unknown, name: string): string | null {
  if (v && typeof v === "object") {
    const val = (v as Node)[`@_${name}`];
    if (typeof val === "string") return val;
  }
  return null;
}

function hrefOf(v: unknown): string | null {
  if (typeof v === "string") return v;
  if (v && typeof v === "object") {
    const url = (v as Node)["@_url"] ?? (v as Node)["@_href"];
    if (typeof url === "string") return url;
  }
  return null;
}

function atomLink(links: unknown, rel: string): string | null {
  for (const link of asArray(links as Node | Node[] | undefined)) {
    if (typeof link !== "object" || link === null) continue;
    const l = link as Node;
    const lrel = typeof l["@_rel"] === "string" ? (l["@_rel"] as string) : "alternate";
    if (lrel === rel && typeof l["@_href"] === "string") return l["@_href"] as string;
  }
  return null;
}

// —— 媒体类型识别 ——
// MIME 优先;MIME 缺失或为通用 application/octet-stream 时退回扩展名。
const AUDIO_EXT = /\.(mp3|m4a|m4b|aac|ogg|oga|opus|wav|flac|mp4)$/i;
const IMAGE_EXT = /\.(jpe?g|png|gif|webp|avif|bmp)$/i;

function mimeOf(value: unknown): string {
  const raw = typeof value === "string" ? value : textOf(value);
  return raw.split(";")[0]!.trim().toLowerCase();
}

function urlPath(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url.split(/[?#]/)[0] ?? url;
  }
}

function looksLikeAudio(url: string, type: unknown): boolean {
  const mime = mimeOf(type);
  if (mime.startsWith("audio/") || mime === "application/ogg") return true;
  if (mime && mime !== "application/octet-stream") return false;
  return AUDIO_EXT.test(urlPath(url));
}

function looksLikeImage(url: string, type: unknown): boolean {
  const mime = mimeOf(type);
  if (mime.startsWith("image/")) return true;
  if (mime && mime !== "application/octet-stream") return false;
  return IMAGE_EXT.test(urlPath(url));
}

function mediaNodes(item: Node, key: string): Node[] {
  const direct = asArray(item[key] as Node | Node[] | undefined);
  const group = item["media:group"] as Node | undefined;
  const nested = group ? asArray(group[key] as Node | Node[] | undefined) : [];
  return [...direct, ...nested];
}

interface AudioInfo {
  url: string;
  type: string | null;
}

function pickAudio(nodes: Node[]): AudioInfo | null {
  for (const node of nodes) {
    if (!node || typeof node !== "object") continue;
    const url = attrOf(node, "url") ?? attrOf(node, "href");
    if (!url) continue;
    const type = attrOf(node, "type");
    const medium = attrOf(node, "medium");
    if (looksLikeAudio(url, type) || (medium === "audio" && !mimeOf(type))) {
      return { url, type: type ? mimeOf(type) || null : null };
    }
  }
  return null;
}

function pickImage(nodes: Node[]): string | null {
  for (const node of nodes) {
    if (!node || typeof node !== "object") continue;
    const url = attrOf(node, "url") ?? attrOf(node, "href");
    if (!url) continue;
    const type = attrOf(node, "type");
    if (looksLikeImage(url, type)) return url;
  }
  return null;
}

function durationSeconds(value: unknown): number | null {
  const raw = textOf(value).trim();
  if (!raw) return null;
  if (/^\d+(\.\d+)?$/.test(raw)) {
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
  }
  const parts = raw.split(":").map((p) => Number(p.trim()));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  if (parts.length === 2) return Math.round(parts[0]! * 60 + parts[1]!);
  if (parts.length === 3) return Math.round(parts[0]! * 3600 + parts[1]! * 60 + parts[2]!);
  return null;
}

function positiveInteger(value: unknown): number | null {
  const raw = textOf(value).trim();
  if (!/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function parseDate(input: string): string {
  if (!input) return new Date().toISOString();
  const d = new Date(input.trim());
  return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
}

function firstImageInHtml(html: string): string | null {
  const m = /<img[^>]+src\s*=\s*["']([^"']+)["']/i.exec(html);
  return m?.[1] ?? null;
}

// 入库 content 上限 256KB:先 sanitize 再截断,excerpt 基于截断后的文本计算
const MAX_CONTENT_LENGTH = 256 * 1024;

interface ItemParts {
  guid: string | null;
  url: string | null;
  title: string;
  author: string | null;
  published: string;
  rawContent: string;
  imageUrl: string | null;
  audio: AudioInfo | null;
  audioDurationSec: number | null;
  episodeNumber: number | null;
  seasonNumber: number | null;
}

function makeItem(parts: ItemParts): ParsedItem {
  const title = parts.title.trim() || "(无标题)";
  const publishedAt = parseDate(parts.published);
  const sanitizedContent = parts.rawContent ? sanitizeFeedHtml(parts.rawContent) : null;
  const content = sanitizedContent === null ? null : sanitizedContent.slice(0, MAX_CONTENT_LENGTH);
  const guid = parts.guid?.trim() || fnv1a(parts.url ?? title);
  return {
    guid,
    url: parts.url,
    title,
    author: parts.author,
    publishedAt,
    excerpt: content ? excerptOf(content) : null,
    content,
    imageUrl: parts.imageUrl ?? (content ? firstImageInHtml(content) : null),
    lang: detectLang(title),
    audioUrl: parts.audio?.url ?? null,
    audioType: parts.audio?.type ?? null,
    audioDurationSec: parts.audioDurationSec,
    episodeNumber: parts.episodeNumber,
    seasonNumber: parts.seasonNumber,
  };
}

interface ItemMedia {
  audio: AudioInfo | null;
  imageUrl: string | null;
  durationSec: number | null;
  episode: number | null;
  season: number | null;
  itunesAuthor: string | null;
  itunesSummary: string;
}

function itemMedia(item: Node): ItemMedia {
  // enclosure 与 media:content 统一交给 pickAudio;Atom 的 rel=enclosure 由 parseAtom 单独挑选。
  const enclosureNodes = [
    ...asArray(item.enclosure as Node | Node[] | undefined),
    ...mediaNodes(item, "media:content"),
  ];
  const audio = pickAudio(enclosureNodes);

  const imageUrl =
    pickImage(asArray(item.enclosure as Node | Node[] | undefined)) ??
    pickImage(mediaNodes(item, "media:thumbnail")) ??
    attrOf(item["itunes:image"], "href") ??
    pickImage(mediaNodes(item, "media:content"));

  return {
    audio,
    imageUrl,
    durationSec: durationSeconds(item["itunes:duration"]),
    episode: positiveInteger(item["itunes:episode"]),
    season: positiveInteger(item["itunes:season"]),
    itunesAuthor: textOf(item["itunes:author"]) || null,
    itunesSummary: textOf(item["itunes:summary"]),
  };
}

function parseRss2(root: Node): FeedParseResult {
  const channel = (root.rss as Node).channel as Node;
  const items = asArray(channel.item as Node | Node[] | undefined).map((raw) => {
    const item = raw as Node;
    const media = itemMedia(item);
    const content = textOf(item["content:encoded"]) || textOf(item.description) || media.itunesSummary;
    return makeItem({
      guid: textOf(item.guid) || null,
      url: textOf(item.link) || null,
      title: textOf(item.title),
      author: textOf(item["dc:creator"]) || textOf(item.author) || media.itunesAuthor,
      published: textOf(item.pubDate) || textOf(item["dc:date"]),
      rawContent: content,
      imageUrl: media.imageUrl,
      audio: media.audio,
      audioDurationSec: media.durationSec,
      episodeNumber: media.episode,
      seasonNumber: media.season,
    });
  });
  const channelImage = channel.image as Node | undefined;
  return {
    title: textOf(channel.title) || "(未命名订阅)",
    siteUrl: textOf(channel.link) || null,
    description: textOf(channel.description) || textOf(channel["itunes:summary"]) || null,
    iconUrl: attrOf(channel["itunes:image"], "href") ?? (channelImage ? textOf(channelImage.url) || null : null),
    author: textOf(channel["itunes:author"]) || textOf(channel["dc:creator"]) || null,
    items,
  };
}

function parseAtom(root: Node): FeedParseResult {
  const feed = root.feed as Node;
  const items = asArray(feed.entry as Node | Node[] | undefined).map((raw) => {
    const entry = raw as Node;
    const media = itemMedia(entry);
    const authorNode = entry.author as Node | undefined;
    return makeItem({
      guid: textOf(entry.id) || null,
      url: atomLink(entry.link, "alternate") ?? atomLink(entry.link, ""),
      title: textOf(entry.title),
      author: authorNode ? textOf(authorNode.name) || null : media.itunesAuthor,
      published: textOf(entry.published) || textOf(entry.updated),
      rawContent: textOf(entry.content) || textOf(entry.summary) || media.itunesSummary,
      imageUrl: media.imageUrl,
      audio: media.audio ?? pickAudio(
        asArray(entry.link as Node | Node[] | undefined).filter((l) => {
          if (typeof l !== "object" || l === null) return false;
          return (l as Node)["@_rel"] === "enclosure";
        })
      ),
      audioDurationSec: media.durationSec,
      episodeNumber: media.episode,
      seasonNumber: media.season,
    });
  });
  const feedAuthor = feed.author as Node | undefined;
  return {
    title: textOf(feed.title) || "(未命名订阅)",
    siteUrl: atomLink(feed.link, "alternate"),
    description: textOf(feed.subtitle) || textOf(feed["itunes:summary"]) || null,
    iconUrl: textOf(feed.icon) || textOf(feed.logo) || attrOf(feed["itunes:image"], "href"),
    author: (feedAuthor ? textOf(feedAuthor.name) || null : null) || textOf(feed["itunes:author"]) || null,
    items,
  };
}

function parseRdf(root: Node): FeedParseResult {
  const rdf = root["rdf:RDF"] as Node;
  const channel = rdf.channel as Node;
  const items = asArray(rdf.item as Node | Node[] | undefined).map((raw) => {
    const item = raw as Node;
    const media = itemMedia(item);
    const content = textOf(item["content:encoded"]) || textOf(item.description) || media.itunesSummary;
    return makeItem({
      guid: textOf(item["@_rdf:about"]) || textOf(item["@_about"]) || null,
      url: textOf(item.link) || null,
      title: textOf(item.title),
      author: textOf(item["dc:creator"]) || media.itunesAuthor,
      published: textOf(item["dc:date"]),
      rawContent: content,
      imageUrl: media.imageUrl,
      audio: media.audio,
      audioDurationSec: media.durationSec,
      episodeNumber: media.episode,
      seasonNumber: media.season,
    });
  });
  return {
    title: textOf(channel.title) || "(未命名订阅)",
    siteUrl: textOf(channel.link) || null,
    description: textOf(channel.description) || null,
    iconUrl: attrOf(channel["itunes:image"], "href") ?? (channel.image ? textOf((channel.image as Node).url) || null : null),
    author: textOf(channel["itunes:author"]) || textOf(channel["dc:creator"]) || null,
    items,
  };
}

interface JsonAttachment {
  url?: string;
  mime_type?: string;
  duration_in_seconds?: number | string;
}

interface JsonFeedItem {
  id?: string;
  url?: string;
  title?: string;
  author?: { name?: string };
  date_published?: string;
  content_html?: string;
  summary?: string;
  image?: string;
  attachments?: JsonAttachment[];
}

function parseJsonFeed(body: string): FeedParseResult {
  const data = JSON.parse(body) as {
    title?: string;
    home_page_url?: string;
    description?: string;
    icon?: string;
    author?: { name?: string };
    items?: JsonFeedItem[];
  };
  const items = (data.items ?? []).map((it) => {
    const attachment = (it.attachments ?? []).find((a) => {
      const mime = mimeOf(a.mime_type);
      return Boolean(a.url) && (mime.startsWith("audio/") || looksLikeAudio(a.url!, a.mime_type));
    });
    const duration = attachment?.duration_in_seconds;
    return makeItem({
      guid: it.id ?? null,
      url: it.url ?? null,
      title: it.title ?? "",
      author: it.author?.name ?? null,
      published: it.date_published ?? "",
      rawContent: it.content_html ?? it.summary ?? "",
      imageUrl: it.image ?? null,
      audio: attachment?.url
        ? { url: attachment.url, type: attachment.mime_type ? mimeOf(attachment.mime_type) || null : null }
        : null,
      audioDurationSec:
        typeof duration === "number" && Number.isFinite(duration) && duration >= 0
          ? Math.round(duration)
          : typeof duration === "string"
            ? durationSeconds(duration)
            : null,
      episodeNumber: null,
      seasonNumber: null,
    });
  });
  return {
    title: data.title ?? "(未命名订阅)",
    siteUrl: data.home_page_url ?? null,
    description: data.description ?? null,
    iconUrl: data.icon ?? null,
    author: data.author?.name ?? null,
    items,
  };
}

export function parseFeed(body: string, contentType?: string | null): FeedParseResult {
  const head = body.slice(0, 200).trimStart();
  if ((contentType?.includes("json") ?? false) || head.startsWith("{") || head.startsWith("[")) {
    return parseJsonFeed(body);
  }
  let doc: Node;
  try {
    doc = parser.parse(body) as Node;
  } catch {
    throw new Error("无法识别的订阅格式:XML 解析失败");
  }
  if (doc.rss) return parseRss2(doc);
  if (doc.feed) return parseAtom(doc);
  if (doc["rdf:RDF"]) return parseRdf(doc);
  throw new Error("无法识别的订阅格式:不是 RSS/Atom/JSON Feed");
}
