import { Hono } from "hono";
import { runScheduled } from "./engine/scheduler";
import { admin } from "./routes/admin";
import { auth } from "./routes/auth";
import { ingest } from "./routes/ingest";
import type { Env } from "./types";

const app = new Hono<{ Bindings: Env }>();

app.get("/api/health", (c) => c.json({ status: "ok" }));
app.route("/ingest", ingest);
app.route("/api/admin", admin);
app.route("/auth", auth);

app.notFound((c) => c.json({ error: "not found" }, 404));
app.onError((err, c) => {
  console.error(err);
  return c.json({ error: "internal error" }, 500);
});

export default {
  fetch: app.fetch,
  scheduled(controller, env, ctx) {
    ctx.waitUntil(
      runScheduled(env, controller.cron, controller.scheduledTime).catch((err) => {
        console.error(`scheduled run (${controller.cron}) failed`, err);
      }),
    );
  },
} satisfies ExportedHandler<Env>;

export { app };
