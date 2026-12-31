import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getDbPool } from "@/lib/db";
import { isNeonConfigured } from "@/lib/config";
import { apiError, handleRouteError, readJsonBody, writeAudit } from "@/lib/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ListQuerySchema = z.object({
  view: z.enum(["companies", "personnel"]).default("companies"),
  search: z.string().trim().max(200).optional(),
  runId: z.string().uuid().optional(),
  companyId: z.string().uuid().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(5).max(100).default(25),
  sort: z.enum(["score", "name", "created_at", "status"]).default("score"),
  order: z.enum(["asc", "desc"]).default("desc"),
});

const DeleteSchema = z.object({
  ids: z.array(z.string().uuid()).min(1).max(1000),
  view: z.enum(["companies", "personnel"]).default("companies"),
});

function parseListQuery(searchParams: URLSearchParams) {
  const raw: Record<string, string> = {};
  for (const key of ["view", "search", "runId", "companyId", "page", "pageSize", "sort", "order"]) {
    const value = searchParams.get(key);
    if (value !== null && value !== "") raw[key] = value;
  }
  return ListQuerySchema.safeParse(raw);
}

export async function GET(req: NextRequest) {
  try {
    if (!isNeonConfigured()) {
      return NextResponse.json({ items: [], pagination: { total: 0, page: 1, pageSize: 25, totalPages: 1 } });
    }

    const parsed = parseListQuery(req.nextUrl.searchParams);
    if (!parsed.success) {
      return apiError(400, "Invalid leads query", "validation_error", parsed.error.issues);
    }
    const { view, search: rawSearch, runId, companyId, page, pageSize, sort, order } = parsed.data;
    const search = rawSearch?.toLowerCase();
    const offset = (page - 1) * pageSize;
    const pool = getDbPool();

    // =======================================================================
    // VIEW 1: COMPANIES / PRACTICES
    // =======================================================================
    if (view === "companies") {
      const conditions: string[] = [];
      const values: unknown[] = [];
      let i = 1;

      if (runId) {
        const idx = i++;
        conditions.push(`l.id IN (
          SELECT ls.lead_id FROM lead_sources ls WHERE ls.run_id = $${idx}
          UNION
          SELECT l2.id FROM leads l2
          JOIN raw_records rr ON rr.source_id = 'gmaps' AND rr.payload->>'place_id' = l2.dedupe_key
          WHERE rr.run_id = $${idx}
        )`);
        values.push(runId);
      }

      if (search) {
        conditions.push(
          `(LOWER(l.name) LIKE $${i} OR LOWER(l.city) LIKE $${i} OR l.phone_e164 LIKE $${i} OR LOWER(l.domain) LIKE $${i})`
        );
        values.push(`%${search}%`);
        i++;
      }

      const whereClause = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
      const sortColumns: Record<string, string> = {
        score: "l.score",
        name: "l.name",
        created_at: "l.created_at",
        status: "l.status",
      };
      const sortColumn = sortColumns[sort] ?? "l.score";

      const sql = `
        SELECT DISTINCT l.id, l.name, l.niche, l.phone_e164, l.email, l.website, l.domain, l.city, l.state, l.address,
               l.decision_maker, l.signals, l.score, l.score_reasons, l.status, l.dedupe_key, l.custom_fields, l.created_at,
               (SELECT COUNT(*) FROM personnel p WHERE p.company_id = l.id) AS staff_count,
               COUNT(*) OVER() AS full_count
        FROM leads l
        ${whereClause}
        ORDER BY ${sortColumn} ${order}, l.created_at DESC
        LIMIT $${i++} OFFSET $${i++}
      `;
      values.push(pageSize, offset);

      const { rows } = await pool.query(sql, values);
      const total = rows.length > 0 ? Number(rows[0].full_count) : 0;
      const totalPages = Math.ceil(total / pageSize);
      const items = rows.map(({ full_count: _fullCount, ...rest }) => rest);

      return NextResponse.json({
        view: "companies",
        items,
        pagination: { total, page, pageSize, totalPages },
        sort: { by: sort, order },
      });
    }

    // =======================================================================
    // VIEW 2: PERSONNEL / STAFF
    // =======================================================================
    const conditions: string[] = [];
    const values: unknown[] = [];
    let i = 1;

    if (companyId) {
      conditions.push(`p.company_id = $${i++}`);
      values.push(companyId);
    }

    if (runId) {
      conditions.push(`p.company_id IN (
        SELECT ls.lead_id FROM lead_sources ls WHERE ls.run_id = $${i++}
      )`);
      values.push(runId);
    }

    if (search) {
      conditions.push(
        `(LOWER(p.full_name) LIKE $${i} OR LOWER(p.title) LIKE $${i} OR LOWER(p.direct_email) LIKE $${i} OR LOWER(l.name) LIKE $${i})`
      );
      values.push(`%${search}%`);
      i++;
    }

    const whereClause = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    const personnelSortColumns: Record<string, string> = {
      score: "p.is_primary_decision_maker",
      name: "p.full_name",
      created_at: "p.created_at",
      status: "p.created_at",
    };
    const sortColumn = personnelSortColumns[sort] ?? "p.is_primary_decision_maker";

    const sql = `
      SELECT p.id, p.company_id, p.full_name, p.title, p.seniority, p.direct_email, p.email_risk_score,
             p.direct_phone, p.linkedin_url, p.is_primary_decision_maker, p.created_at,
             l.name AS company_name, l.domain AS company_domain, l.city, l.state, l.score AS company_score,
             COUNT(*) OVER() AS full_count
      FROM personnel p
      LEFT JOIN leads l ON p.company_id = l.id
      ${whereClause}
      ORDER BY ${sortColumn} ${order}, p.created_at DESC
      LIMIT $${i++} OFFSET $${i++}
    `;
    values.push(pageSize, offset);

    const { rows } = await pool.query(sql, values);
    const total = rows.length > 0 ? Number(rows[0].full_count) : 0;
    const totalPages = Math.ceil(total / pageSize);
    const items = rows.map(({ full_count: _fullCount, ...rest }) => rest);

    return NextResponse.json({
      view: "personnel",
      items,
      pagination: { total, page, pageSize, totalPages },
      sort: { by: sort, order },
    });
  } catch (err) {
    return handleRouteError(err, "api.leads.list_failed");
  }
}

export async function DELETE(req: NextRequest) {
  try {
    if (!isNeonConfigured()) return apiError(500, "DATABASE_URL is missing", "config_error");
    const parsed = await readJsonBody(req, DeleteSchema);
    if (!parsed.ok) return parsed.response;
    const { ids, view } = parsed.data;
    const pool = getDbPool();

    if (view === "personnel") {
      const res = await pool.query(`DELETE FROM personnel WHERE id = ANY($1::uuid[])`, [ids]);
      await writeAudit(pool, "leads.personnel.deleted", "operator", { count: res.rowCount, ids });
      return NextResponse.json({ ok: true, deletedCount: res.rowCount });
    }

    const res = await pool.query(`DELETE FROM leads WHERE id = ANY($1::uuid[])`, [ids]);
    await writeAudit(pool, "leads.companies.deleted", "operator", { count: res.rowCount, ids });
    return NextResponse.json({ ok: true, deletedCount: res.rowCount });
  } catch (err) {
    return handleRouteError(err, "api.leads.delete_failed");
  }
}
