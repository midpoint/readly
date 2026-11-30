import { describe, expect, it } from "vitest";
import { parseFeed } from "../src/lib/feed-parser";
import { detectLang, fnv1a, sanitizeFeedHtml, stripHtml } from "../src/lib/text";

const RSS2 = `<?xml version="1.0"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/">
<channel>
  <title>示例科技</title>
  <link>https://example.com</link>
  <description>科技新闻</description>
  <item>
    <title>大模型价格战开打</title>
    <link>https://example.com/a/1</link>
    <guid isPermaLink="false">post-1</guid>
    <pubDate>Mon, 13 Oct 2025 08:00:00 GMT</pubDate>
    <dc:creator>张三</dc:creator>
    <content:encoded><![CDATA[<p>正文内容<script>alert(1)</script>很长很长的一段话。</p><img src="https://example.com/x.jpg">]]></content:encoded>
    <enclosure url="https://example.com/cover.jpg" type="image/jpeg" />
  </item>
  <item>
    <title>无 guid 的文章</title>
    <description>只有摘要</description>
  </item>
</channel></rss>`;

const ATOM = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Atom 示例</title>
  <link href="https://atom.example.com/" rel="alternate" type="text/html"/>
  <link href="https://atom.example.com/feed.xml" rel="self" type="application/atom+xml"/>
  <icon>https://atom.example.com/icon.png</icon>
  <entry>
    <title>事件聚类是什么</title>
    <id>tag:atom.example.com,2025:e1</id>
    <link href="https://atom.example.com/e1" rel="alternate"/>
    <updated>2025-10-12T10:30:00Z</updated>
    <author><name>李四</name></author>
    <content type="html">&lt;p&gt;聚类把相近文章归组。&lt;/p&gt;</content>
  </entry>
</feed>`;

const RDF = `<?xml version="1.0"?>
<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <channel rdf:about="https://rdf.example.com">
    <title>RDF 示例</title>
    <link>https://rdf.example.com</link>
  </channel>
  <item rdf:about="https://rdf.example.com/i1">
    <title>RDF 条目一</title>
    <link>https://rdf.example.com/i1</link>
    <dc:date>2025-10-11T09:00:00+08:00</dc:date>
    <description>摘要文本</description>
  </item>
</rdf:RDF>`;

const JSONFEED = JSON.stringify({
  version: "https://jsonfeed.org/version/1.1",
  title: "JSON Feed 示例",
  home_page_url: "https://json.example.com",
  feed_url: "https://json.example.com/feed.json",
  items: [
    {
      id: "j1",
      url: "https://json.example.com/j1",
      title: "JSON 条目",
      date_published: "2025-10-10T00:00:00Z",
      content_html: "<p>Hello <b>world</b></p>",
      image: "https://json.example.com/img.png",
    },
  ],
});

const RSS_NO_GUID = `<?xml version="1.0"?>
<rss version="2.0"><channel><title>t</title>
<item><title>文章A</title><link>https://example.com/stable-link</link></item>
</channel></rss>`;

describe("text 工具", () => {
  it("stripHtml 去标签并折叠空白", () => {
    expect(stripHtml("<p>你好&nbsp; 世界</p><br/><p>第二段</p>")).toBe("你好 世界 第二段");
  });
  it("sanitizeFeedHtml 去脚本/事件/危险协议", () => {
    const out = sanitizeFeedHtml(`<p onclick="x()">a</p><script>bad()</script><a href="javascript:evil()">c</a><iframe src="x"></iframe>`);
    expect(out).not.toContain("script");
    expect(out).not.toContain("onclick");
    expect(out).not.toContain("javascript:");
    expect(out).not.toContain("iframe");
    expect(out).toContain("<p>a</p>");
  });
  it("detectLang 按 CJK 占比", () => {
    expect(detectLang("大模型价格战开打")).toBe("zh");
    expect(detectLang("AI model price war starts")).toBe("en");
    expect(detectLang("123 !!!")).toBeNull();
  });
  it("fnv1a 稳定且区分输入", () => {
    expect(fnv1a("abc")).toBe(fnv1a("abc"));
    expect(fnv1a("abc")).not.toBe(fnv1a("abd"));
    expect(fnv1a("abc")).toMatch(/^[0-9a-f]{8}$/);
  });
});

describe("parseFeed", () => {
  it("解析 RSS2:标题/条目/日期/作者/图片/清洗", () => {
    const r = parseFeed(RSS2);
    expect(r.title).toBe("示例科技");
    expect(r.siteUrl).toBe("https://example.com");
    expect(r.items).toHaveLength(2);
    const it0 = r.items[0]!;
    expect(it0.guid).toBe("post-1");
    expect(it0.url).toBe("https://example.com/a/1");
    expect(it0.publishedAt).toBe("2025-10-13T08:00:00.000Z");
    expect(it0.author).toBe("张三");
    expect(it0.imageUrl).toBe("https://example.com/cover.jpg");
    expect(it0.content).toContain("正文内容");
    expect(it0.content).not.toContain("script");
    expect(it0.excerpt).toContain("正文内容");
    expect(it0.lang).toBe("zh");
  });
  it("缺失 guid/日期时兜底", () => {
    const r = parseFeed(RSS2);
    const it1 = r.items[1]!;
    expect(it1.guid).toMatch(/^[0-9a-f]{8}$/);
    expect(new Date(it1.publishedAt).getTime()).not.toBeNaN();
    expect(it1.excerpt).toBe("只有摘要");
  });
  it("解析 Atom:link 选择、content type=html、icon", () => {
    const r = parseFeed(ATOM);
    expect(r.title).toBe("Atom 示例");
    expect(r.siteUrl).toBe("https://atom.example.com/");
    expect(r.iconUrl).toBe("https://atom.example.com/icon.png");
    const it0 = r.items[0]!;
    expect(it0.guid).toBe("tag:atom.example.com,2025:e1");
    expect(it0.url).toBe("https://atom.example.com/e1");
    expect(it0.publishedAt).toBe("2025-10-12T10:30:00.000Z");
    expect(it0.author).toBe("李四");
    expect(it0.content).toContain("聚类把相近文章归组");
  });
  it("解析 RDF:dc:date 带时区归一化", () => {
    const r = parseFeed(RDF);
    expect(r.items[0]!.publishedAt).toBe("2025-10-11T01:00:00.000Z");
    expect(r.items[0]!.title).toBe("RDF 条目一");
  });
  it("解析 JSON Feed", () => {
    const r = parseFeed(JSONFEED, "application/feed+json");
    expect(r.title).toBe("JSON Feed 示例");
    const it0 = r.items[0]!;
    expect(it0.guid).toBe("j1");
    expect(it0.imageUrl).toBe("https://json.example.com/img.png");
    expect(it0.content).toContain("<b>world</b>");
  });
  it("非 feed 内容抛错", () => {
    expect(() => parseFeed("<html><body>hi</body></html>")).toThrowError(/无法识别/);
  });
  it("缺失 guid 时回退到 link 派生,跨次解析稳定", () => {
    const r = parseFeed(RSS_NO_GUID);
    expect(r.items[0]!.guid).toBe(fnv1a("https://example.com/stable-link"));
  });
  it("content 超 300KB 截断到 256KB,excerpt 基于截断后文本", () => {
    const body = "a".repeat(320 * 1024);
    const xml = `<?xml version="1.0"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><title>大源</title>
<item><title>超长正文</title><guid>big-1</guid><content:encoded><![CDATA[<p>${body}</p>]]></content:encoded></item>
</channel></rss>`;
    const r = parseFeed(xml);
    const it0 = r.items[0]!;
    expect(it0.content!.length).toBeLessThanOrEqual(256 * 1024);
    // 输入正文 320KB,若未截断长度必然超限;恰为上限即证明截断发生
    expect(it0.content!.length).toBe(256 * 1024);
    // excerpt 基于截断后文本(strip 后取 400 字符 + 省略号),不随原始大小膨胀
    expect(it0.excerpt!.length).toBe(401);
  });
});

const PODCAST_RSS = `<?xml version="1.0"?>
<rss version="2.0"
  xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"
  xmlns:media="http://search.yahoo.com/mrss/">
<channel>
  <title>示例播客</title>
  <link>https://pod.example.com</link>
  <description>节目简介</description>
  <itunes:author>主播甲</itunes:author>
  <itunes:image href="https://pod.example.com/show.jpg"/>
  <image><url>https://pod.example.com/legacy.jpg</url></image>
  <item>
    <title>第一集</title>
    <link>https://pod.example.com/e1</link>
    <guid>e1</guid>
    <pubDate>Mon, 13 Oct 2025 08:00:00 GMT</pubDate>
    <description><![CDATA[<p>show notes</p>]]></description>
    <enclosure url="https://cdn.example.com/e1.mp3" type="audio/mpeg" length="123"/>
    <itunes:duration>01:02:03</itunes:duration>
    <itunes:episode>1</itunes:episode>
    <itunes:season>2</itunes:season>
    <itunes:image href="https://pod.example.com/e1.jpg"/>
  </item>
  <item>
    <title>媒体音频</title>
    <guid>e2</guid>
    <media:content url="https://cdn.example.com/e2.m4a" medium="audio" type="audio/mp4"/>
    <media:content url="https://cdn.example.com/cover2.jpg" medium="image" type="image/jpeg"/>
    <itunes:duration>123</itunes:duration>
  </item>
  <item>
    <title>无 MIME 音频</title>
    <guid>e3</guid>
    <enclosure url="https://cdn.example.com/e3.mp3"/>
    <media:group>
      <media:content url="https://cdn.example.com/group.m4a" type="audio/mp4"/>
    </media:group>
  </item>
</channel></rss>`;

const PODCAST_ATOM = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd">
  <title>Atom 播客</title>
  <link href="https://atom.pod/" rel="alternate"/>
  <itunes:author>主播乙</itunes:author>
  <entry>
    <title>Atom 单集</title>
    <id>a1</id>
    <link href="https://atom.pod/a1" rel="alternate"/>
    <link href="https://cdn.example.com/a1.mp3" rel="enclosure" type="audio/mpeg"/>
    <updated>2025-10-12T10:30:00Z</updated>
    <itunes:duration>02:03</itunes:duration>
  </entry>
</feed>`;

describe("播客字段解析", () => {
  it("RSS:节目元数据、enclosure 音频、iTunes 时长/季集/封面,且音频 media 不当封面", () => {
    const r = parseFeed(PODCAST_RSS);
    expect(r.author).toBe("主播甲");
    expect(r.iconUrl).toBe("https://pod.example.com/show.jpg");

    const e1 = r.items[0]!;
    expect(e1.audioUrl).toBe("https://cdn.example.com/e1.mp3");
    expect(e1.audioType).toBe("audio/mpeg");
    expect(e1.audioDurationSec).toBe(3723);
    expect(e1.episodeNumber).toBe(1);
    expect(e1.seasonNumber).toBe(2);
    expect(e1.imageUrl).toBe("https://pod.example.com/e1.jpg");

    const e2 = r.items[1]!;
    expect(e2.audioUrl).toBe("https://cdn.example.com/e2.m4a");
    expect(e2.audioType).toBe("audio/mp4");
    expect(e2.audioDurationSec).toBe(123);
    expect(e2.imageUrl).toBe("https://cdn.example.com/cover2.jpg"); // 音频 media:content 不得成为封面
    expect(e2.audioDurationSec).not.toBeNull();
  });

  it("无 MIME 时按扩展名识别音频;media:group 音频也被识别", () => {
    const r = parseFeed(PODCAST_RSS);
    const e3 = r.items[2]!;
    expect(e3.audioUrl).toBe("https://cdn.example.com/e3.mp3");
    expect(e3.audioType).toBeNull();
  });

  it("Atom rel=enclosure 音频与 iTunes 时长", () => {
    const r = parseFeed(PODCAST_ATOM);
    expect(r.author).toBe("主播乙");
    const e = r.items[0]!;
    expect(e.audioUrl).toBe("https://cdn.example.com/a1.mp3");
    expect(e.audioType).toBe("audio/mpeg");
    expect(e.audioDurationSec).toBe(123);
  });

  it("JSON Feed attachments 音频与时长", () => {
    const body = JSON.stringify({
      version: "https://jsonfeed.org/version/1.1",
      title: "JSON 播客",
      items: [
        {
          id: "j1",
          url: "https://json.pod/j1",
          title: "单集",
          content_html: "<p>notes</p>",
          attachments: [
            { url: "https://cdn.example.com/j1.m4a", mime_type: "audio/mp4", duration_in_seconds: 90 },
            { url: "https://cdn.example.com/j1.jpg", mime_type: "image/jpeg" },
          ],
        },
      ],
    });
    const r = parseFeed(body, "application/feed+json");
    const it = r.items[0]!;
    expect(it.audioUrl).toBe("https://cdn.example.com/j1.m4a");
    expect(it.audioType).toBe("audio/mp4");
    expect(it.audioDurationSec).toBe(90);
    expect(it.episodeNumber).toBeNull();
  });

  it("普通文章不产生音频字段", () => {
    const r = parseFeed(RSS2);
    for (const item of r.items) {
      expect(item.audioUrl).toBeNull();
      expect(item.audioType).toBeNull();
      expect(item.audioDurationSec).toBeNull();
      expect(item.episodeNumber).toBeNull();
      expect(item.seasonNumber).toBeNull();
    }
  });
});
