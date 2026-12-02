import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import type { Env } from "./env";
import { authMiddleware } from "./auth";
import { fail } from "./respond";
import ai from "./routes/ai";
import articles from "./routes/articles";
import audio from "./routes/audio";
import podcasts from "./routes/podcasts";
import auth from "./routes/auth";
import categories from "./routes/categories";
import feeds from "./routes/feeds";
import fever from "./routes/fever";
import greader from "./routes/greader";
import health from "./routes/health";
import proxy from "./routes/proxy";
import refreshRoutes from "./routes/refresh";
import settingsRoutes from "./routes/settings";
import stats from "./routes/stats";
import { refreshDueFeeds } from "./lib/refresh";
import { cleanupOldArticles } from "./lib/retention";

const app = new Hono<{ Bindings: Env }>();

app.use("/api/*", authMiddleware);
app.route("/api", health);
app.route("/api", auth);
app.route("/api", categories);
app.route("/api", feeds);
app.route("/api", articles);
app.route("/api", audio);
app.route("/api", podcasts);
app.route("/api", ai);
app.route("/api", stats);
app.route("/api", settingsRoutes);
app.route("/api", refreshRoutes);
app.route("/api", proxy);
app.route("/", greader);
app.route("/", fever);

app.notFound((c) => fail(c, 404, "not_found", "接口不存在"));
app.onError((err, c) => {
  if (err instanceof HTTPException) return err.getResponse();
  console.error(err);
  return fail(c, 500, "internal_error", "服务器内部错误");
});

export default {
  fetch: app.fetch,
  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(
      refreshDueFeeds(env.DB).then((r) => {
        console.log(`[readly] scheduled refresh: processed=${r.processed} remaining=${r.remaining} done=${r.done}`);
      })
    );
    // 保留期清理每小时一次即可:每分钟跑会在「有大量受保护旧文章」时反复扫描。
    // 失败不影响 refresh 的日志与结果:单独一条 waitUntil + catch。
    if (new Date(controller.scheduledTime).getUTCMinutes() === 0) {
      ctx.waitUntil(
        cleanupOldArticles(env.DB)
          .then((r) => {
            console.log(`[readly] retention cleanup: deleted=${r.deleted}`);
          })
          .catch((err) => {
            console.error("[readly] retention cleanup failed", err);
          })
      );
    }
  },
} satisfies ExportedHandler<Env>;
