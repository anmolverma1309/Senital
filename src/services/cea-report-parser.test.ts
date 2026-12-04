import assert from "node:assert/strict";
import { test } from "node:test";
import { odishaCeaReportFixture } from "./cea-report-parser.fixture.ts";
import { parseCeaReport, type CeaNormalizedWorksheet } from "./cea-report-parser.ts";

test("parses the one confirmed Odisha state total while preserving source provenance", () => {
  const record = parseCeaReport(odishaCeaReportFixture);

  assert.equal(record.recordType, "official_report");
  assert.equal(record.sourceFileName, "dgr2-2026-10-20.xls");
  assert.equal(record.sourceUrl, "https://npp.gov.in/publishedReports");
  assert.equal(record.sourceUrlType, "published_reports_page");
  assert.equal(record.reportDate, "2026-10-20");
  assert.equal(record.worksheetName, "OPM1_2");
  assert.equal(record.sourceExcelRow, 1286);
  assert.equal(record.retrievedAt, "2026-10-23T10:00:00.000Z");
  assert.deepEqual(
    Object.values(record.metrics).map(({ sourceCellAddress, sourceValue, value, unit }) =>
      [sourceCellAddress, sourceValue, value, unit]),
    [
      ["H1286", "12104.55", 12104.55, "MW"],
      ["I1286", "244.65", 244.65, "MU"],
      ["J1286", "235.68", 235.68, "MU"],
      ["K1286", "44018.66", 44018.66, "MU"],
      ["L1286", "42717.33", 42717.33, "MU"],
      ["N1286", "0.00", 0, "MW"],
    ],
  );
  assert.equal(record.metrics.capacityUnderOutage.sourceFieldLabel, "Capacity under outage (MW)");
  assert.equal(
    record.metrics.yearToDateActualGeneration.sourceFieldLabel,
    "April 1 till date (2026-27): actual generation (MU)",
  );
  assert.ok(!("coalStock" in record.metrics));
});

test("rejects a missing or ambiguous metric header", () => {
  const missing: CeaNormalizedWorksheet = {
    ...odishaCeaReportFixture,
    headers: odishaCeaReportFixture.headers.filter((header) => header.column !== "J"),
  };
  assert.throws(() => parseCeaReport(missing), /Missing header/);

  const ambiguous: CeaNormalizedWorksheet = {
    ...odishaCeaReportFixture,
    headers: [
      ...odishaCeaReportFixture.headers,
      { column: "O", label: "Today's actual generation (MU)" },
    ],
  };
  assert.throws(() => parseCeaReport(ambiguous), /Ambiguous header/);
});

test("rejects an impossible report date", () => {
  const worksheet: CeaNormalizedWorksheet = {
    ...odishaCeaReportFixture,
    metadata: { ...odishaCeaReportFixture.metadata, reportDate: "2026-02-30" },
  };
  assert.throws(() => parseCeaReport(worksheet), /Invalid report date/);
  const localizedDate: CeaNormalizedWorksheet = {
    ...odishaCeaReportFixture,
    metadata: { ...odishaCeaReportFixture.metadata, reportDate: "20/10/2026" },
  };
  assert.throws(() => parseCeaReport(localizedDate), /Invalid report date/);
});

test("rejects invalid retrieval timestamps and timestamps without an explicit timezone", () => {
  for (const retrievedAt of [
    "2026-02-30T10:00:00.000Z",
    "2026-10-23T25:00:00Z",
    "2026-10-23T10:00:00",
  ]) {
    const worksheet: CeaNormalizedWorksheet = {
      ...odishaCeaReportFixture,
      metadata: { ...odishaCeaReportFixture.metadata, retrievedAt },
    };
    assert.throws(() => parseCeaReport(worksheet), /Invalid retrieval timestamp/);
  }
});

test("rejects blank, dash, N/A and malformed numeric cells instead of coercing them", () => {
  for (const invalid of ["", "-", "N/A", "235.68 MW", "1,234.5"]) {
    const worksheet: CeaNormalizedWorksheet = {
      ...odishaCeaReportFixture,
      rows: [{
        ...odishaCeaReportFixture.rows[0]!,
        cells: { ...odishaCeaReportFixture.rows[0]!.cells, J: invalid },
      }],
    };
    assert.throws(() => parseCeaReport(worksheet), /value for todayActualGeneration/);
  }
});

test("rejects null and absent numeric cells with a clear missing-value error", () => {
  for (const cells of [
    { ...odishaCeaReportFixture.rows[0]!.cells, J: null },
    Object.fromEntries(
      Object.entries(odishaCeaReportFixture.rows[0]!.cells).filter(([column]) => column !== "J"),
    ),
  ]) {
    const worksheet: CeaNormalizedWorksheet = {
      ...odishaCeaReportFixture,
      rows: [{ ...odishaCeaReportFixture.rows[0]!, cells }],
    };
    assert.throws(() => parseCeaReport(worksheet), /Missing value for todayActualGeneration/);
  }
});

test("requires exactly one Odisha STATE TOTAL row", () => {
  const none: CeaNormalizedWorksheet = {
    ...odishaCeaReportFixture,
    rows: [],
  };
  assert.throws(() => parseCeaReport(none), /exactly one Odisha STATE TOTAL row; found 0/);

  const worksheet: CeaNormalizedWorksheet = {
    ...odishaCeaReportFixture,
    rows: [
      ...odishaCeaReportFixture.rows,
      { ...odishaCeaReportFixture.rows[0]!, excelRow: 1287 },
    ],
  };
  assert.throws(() => parseCeaReport(worksheet), /exactly one Odisha STATE TOTAL/);
});
