import { Hono } from "hono";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "../../db/client";
import { adminUser, type AuthEnv } from "../../middleware/auth";
import { pathInt, validate } from "../../lib/validation";
import { badRequest, notFound } from "../../lib/errors";
export const orderGroupRoutes = new Hono<AuthEnv>()
  .get("/:course_id/order-groups", adminUser, async (c) => {
    const course = pathInt(c, "course_id");
    const rows =
      await db.execute(sql`SELECT g.id, g.name, u.full_name AS teacher_name, og.order_id
    FROM teacher_groups g LEFT JOIN users u ON u.id = g.teacher_id
    LEFT JOIN course_topic_order_groups og ON og.group_id = g.id AND og.course_id = ${course}
    WHERE g.is_active AND (g.course_id = ${course} OR EXISTS (
      SELECT 1 FROM group_course_links gc WHERE gc.group_id = g.id AND gc.course_id = ${course})) ORDER BY g.name, g.id`);
    return c.json(rows);
  })
  .put(
    "/:course_id/order-groups/:group_id",
    adminUser,
    validate(
      "json",
      z.object({ order_id: z.number().int().positive().nullable() }),
    ),
    async (c) => {
      const course = pathInt(c, "course_id");
      const group = pathInt(c, "group_id");
      const order = c.req.valid("json").order_id;
      await db.transaction(async (tx) => {
        const [g] =
          await tx.execute(sql`SELECT id FROM teacher_groups WHERE id = ${group} AND is_active
      AND (course_id = ${course} OR EXISTS (SELECT 1 FROM group_course_links WHERE group_id = ${group} AND course_id = ${course})) FOR UPDATE`);
        if (!g) throw badRequest("Link this course to an active group first");
        if (order === null) {
          await tx.execute(
            sql`DELETE FROM course_topic_order_groups WHERE course_id = ${course} AND group_id = ${group}`,
          );
          return;
        }
        const [o] = await tx.execute(
          sql`SELECT id FROM course_topic_orders WHERE id = ${order} AND course_id = ${course}`,
        );
        if (!o) throw notFound("Topic order not found");
        await tx.execute(sql`INSERT INTO course_topic_order_groups (course_id, group_id, order_id) VALUES (${course}, ${group}, ${order})
      ON CONFLICT (course_id, group_id) DO UPDATE SET order_id = EXCLUDED.order_id`);
      });
      return c.json({ ok: true });
    },
  );
