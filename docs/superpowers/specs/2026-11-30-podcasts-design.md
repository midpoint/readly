# 播客支持设计

日期:2026-11-30

## 背景与范围

Readly 此前只能把播客 RSS 当普通文章订阅:解析阶段丢弃 `enclosure`,数据库无音频字段,界面无播放器。本次补齐核心播客体验,目标是在不引入第二套内容系统的前提下让播客单集可听、可续播、可按节目浏览。

范围内:

- 音频解析:`enclosure`、`media:content`、`media:group`、Atom `rel=enclosure`、JSON Feed `attachments`;iTunes 时长、季/集号、作者、封面;`media:thumbnail`。
- 单集仍进入 `articles` 文章流,已读/收藏/稍后读/AI/关键词规则继续可用。
- 独立「播客」页:按订阅源聚合节目、单集列表、继续收听。
- 全局播放器:播放/暂停、±15/30 秒、拖动进度、倍速、进度记忆、Media Session(锁屏控制)。
- 音频路径:默认直连;可按订阅源开启 Worker Range 代理。

明确不做:转写/字幕、离线缓存、HLS/DASH、第三方客户端 enclosure 扩展(Google Reader / Fever 协议不承载音频)、独立播客状态表。

## 设计原则

播客单集就是文章,节目是从订阅源派生的视图。由此:

- 不新增 `podcasts`/`episodes` 表,不复制内容;
- 不新增 `feeds.is_podcast` 列,`Feed.isPodcast` 由 `EXISTS(audio_url)` 计算;
- 单集封面复用 `articles.image_url`,节目封面复用 `feeds.icon_url`(缺失时回退最新带图单集);
- 收听进度只存本机 localStorage,与已读状态分离。

## 数据模型

迁移 `worker/migrations/0002_podcasts.sql`:

```sql
ALTER TABLE articles ADD COLUMN audio_url TEXT;
ALTER TABLE articles ADD COLUMN audio_type TEXT;
ALTER TABLE articles ADD COLUMN audio_duration_sec INTEGER;
ALTER TABLE articles ADD COLUMN episode_number INTEGER;
ALTER TABLE articles ADD COLUMN season_number INTEGER;

ALTER TABLE feeds ADD COLUMN author TEXT;
ALTER TABLE feeds ADD COLUMN audio_proxy INTEGER NOT NULL DEFAULT 0;

CREATE INDEX idx_articles_audio_feed
  ON articles(feed_id, published_at DESC, id DESC)
  WHERE audio_url IS NOT NULL;

UPDATE feeds SET last_etag = NULL, last_modified = NULL, next_refresh_at = NULL;
```

迁移清空验证器,使下一次抓取重新完整解析以回填历史单集的音频字段。已从源中消失的旧单集无法补全。

共享类型(`shared/src/index.ts`)扩展:列表/详情增加 5 个音频字段与 `audioProxy`;`Feed` 增加 `author`、`isPodcast`、`audioProxy`;新增 `PodcastSummary`。

## 解析

`worker/src/lib/feed-parser.ts`:

- MIME 优先、扩展名回退识别音频;音频型 `media:content` 不再被误当封面。
- 时长支持纯秒、`MM:SS`、`HH:MM:SS` 与小数;季/集号仅接受正整数。
- RSS2/RDF:enclosure + media + iTunes;Atom:alternate/enclosure 链接分离,iTunes 字段共享;JSON Feed:第一个音频附件。
- 节目元数据:`itunes:image` / `channel/image` → `icon_url`,`itunes:author` → `author`,`itunes:summary` 仅在缺少描述时回退。

## 入库

`worker/src/lib/refresh.ts`:

- `INSERT OR IGNORE` 携带 5 个音频列。
- 对含音频条目追加带条件的 `UPDATE ... WHERE audio_url IS NULL`,只回填旧文章,不覆盖正文/全文/AI/状态;`inserted` 只统计 INSERT 的 `meta.changes`。
- 定时刷新与添加/改址/手动刷新都补齐 `author`(COALESCE,不覆盖已有值)。

## API

- `GET /api/articles?audio=1`:在既有过滤/游标/排序上追加 `audio_url IS NOT NULL`。
- `GET /api/podcasts`:聚合存在音频单集的源,返回单集数、未读数、最新时间、封面回退,按最新时间倒序。
- `PATCH /api/feeds/:id` 接受 `audioProxy` 布尔值;非法类型返回 `400 invalid_audio_proxy`。
- `GET /api/articles/:id/audio-url`(需 Bearer):仅当文章有音频且源开启代理时签发 6 小时 HMAC-SHA256 URL。
- `GET|HEAD /api/articles/:id/audio`:校验签名与过期 → 重新读 D1 中的音频地址与开关(客户端不能指定 URL)→ 流式转发。保留上游 200/206/416;白名单响应头;`text/html`/`xhtml` 拒绝为 502;附加 `Cache-Control: private, no-store` 与 `nosniff`。
- `worker/src/auth.ts` 在令牌校验前精确放行 `/api/articles/\d+/audio`,原因是不便给 `<audio>` 附加 Bearer 头。

## 前端

- `modules/audio-progress.ts`:localStorage 键 `readly:player:v1`(倍速、最近播放)与 `readly:podcast-progress:v1`(按文章进度,上限 500 条);5 秒节流写入,暂停/拖动/结束/pagehide 立即写入;异常静默降级。
- `stores/player.ts`:模块级单例 `HTMLAudioElement` 与 generation 守卫;切集前保存旧进度;直连或先取签名地址;Media Session 元数据与动作;`restore()` 只加载不自动播放。
- `GlobalPlayer.vue` 挂在 `App.vue`,跨路由持续播放;移动端列表页为底部导航抬高。
- `EpisodeCard.vue` 在 `ReaderPane` 正文前展示季/集、时长与播放控制。
- `ArticleMarks.vue` 为音频条目增加 🎧 + 时长标记(列表/卡片共用,不嵌套按钮)。
- `Podcasts.vue` + `stores/podcasts.ts`:节目列表、单集分页、继续收听、打开 shownotes(跳转阅读器)、状态复用文章 store。
- 侧栏与「更多」弹层新增播客入口;源菜单对 `isPodcast` 源提供「音频代理:开/关」;空格键切换播放。

## 测试

- Worker:解析(各格式、无 MIME、media:group、音频不当封面、时长格式)、历史回填与 `inserted` 计数、列表/详情音频字段与 `audio=1`、播客聚合、签名缺失/伪造/过期/挪用、SSRF 初始与重定向、206/416/HEAD/HTML。
- Web:进度节流/恢复/完成重播/淘汰、直连不请求签名、代理先签发、切集保存进度、倍速与恢复、Media Session、直连失败建议代理、播放器跨页面存在、EpisodeCard 与播客页交互、🎧 标记、侧栏代理开关(含未分类源)。

## 风险与边界

- 代理增加 Worker 请求与流量:默认直连、按源开启、不自动回退。
- 部分源忽略 Range 返回 200,代理照实透传,不伪造 206。
- 私有音频(需 Cookie/自定义鉴权)不保证可播;不会把永久令牌放进 URL。
- 进度只在当前浏览器,不跨设备;无离线和转写。