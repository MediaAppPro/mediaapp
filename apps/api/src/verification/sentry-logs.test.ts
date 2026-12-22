// pino's records as Sentry logs (#140, step 3), through the real SDK and the
// API's own Fastify logger. The probe runs in a child process on the same
// runtime as this test, because `Sentry.init` changes the process for good.
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { FILTERED } from "@mediaapp/shared";

interface Attribute {
  value: unknown;
  type: string;
}
interface LogRecord {
  level: string;
  body: string;
  attributes: Record<string, Attribute>;
}
interface Item {
  type: string;
  payload: { items?: LogRecord[] };
}

const probe = fileURLToPath(new URL("./sentry-logs-probe.ts", import.meta.url));

async function run(argument: "logs" | "off"): Promise<Item[]> {
  const { stdout } = await promisify(execFile)(process.execPath, [
    probe,
    argument,
  ]);
  return (JSON.parse(stdout) as { items: Item[] }).items;
}

describe("Sentry logs from pino", () => {
  describe("with SENTRY_LOGS=true", () => {
    let items: Item[];
    let records: LogRecord[];

    beforeAll(async () => {
      items = await run("logs");
      records = items.flatMap((item) => item.payload.items ?? []);
    }, 30_000);

    it("sends info and above as logs, and no record as an issue", () => {
      expect(items.map((item) => item.type)).toEqual(["log"]);
      expect(records.map((r) => [r.level, r.body])).toEqual([
        ["info", "incoming request"],
        ["info", "probe info record"],
        ["warn", `password: ${FILTERED}`],
        ["error", "probe failed"],
        ["error", "query failed"],
        ["info", "request completed"],
      ]);
    });

    it("keeps the request id, release and environment of each record", () => {
      for (const record of records) {
        expect(record.attributes["reqId"]?.value).toMatch(
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
        );
        expect(record.attributes["sentry.release"]?.value).toBe(
          "mediaapp@0.0.0-probe",
        );
        expect(record.attributes["sentry.environment"]?.value).toBe("probe");
      }
    });

    it("scrubs each record: secrets, the query string and the address", () => {
      const sent = JSON.stringify(items);
      for (const secret of [
        "probe-database-password-71c2",
        "probe-prose-password",
        "probe-query-token",
        "203.0.113.7",
        "probe-param-value",
        "probe-detail-value",
      ]) {
        expect(sent).not.toContain(secret);
      }
      const incoming = records[0]?.attributes["req"]?.value;
      expect(JSON.parse(String(incoming))).toMatchObject({
        method: "GET",
        url: "/logs",
        remoteAddress: FILTERED,
      });
      const failed = records.find((r) => r.body === "query failed");
      expect(
        Object.keys(JSON.parse(String(failed?.attributes["err"]?.value))),
      ).toEqual(["type", "message", "stack"]);
      expect(records[1]?.attributes["database"]?.value).toBe(
        `postgres://${FILTERED}@db/app`,
      );
    });
  });

  it("sends no log with SENTRY_LOGS=false", async () => {
    expect(await run("off")).toEqual([]);
  }, 30_000);
});
