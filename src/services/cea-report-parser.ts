/**
 * Parses explicitly normalized worksheet cells. This does not read XLS files,
 * download reports, or feed values into the grid engine.
 */

export interface CeaReportMetadata {
  sourceFileName: string;
  sourceUrl: string;
  sourceUrlType: "published_reports_page" | "direct_report_download";
  reportTitle: string;
  reportDate: string;
  worksheetName: string;
  retrievedAt: string;
}

export interface CeaHeaderCell {
  column: string;
  label: string;
}

export interface CeaNormalizedStateRow {
  excelRow: number;
  state: string;
  rowLabel: string;
  cells: Record<string, string | null | undefined>;
}

export interface CeaNormalizedWorksheet {
  metadata: CeaReportMetadata;
  headers: CeaHeaderCell[];
  rows: CeaNormalizedStateRow[];
}

export type CeaMetricName =
  | "monitoredCapacity"
  | "todayProgramGeneration"
  | "todayActualGeneration"
  | "yearToDateProgramGeneration"
  | "yearToDateActualGeneration"
  | "capacityUnderOutage";

export interface CeaOfficialMetric {
  name: CeaMetricName;
  /** Exact header cell text supplied in the normalized worksheet. */
  sourceFieldLabel: string;
  sourceCellAddress: string;
  sourceValue: string;
  value: number;
  unit: "MW" | "MU";
}

export interface CeaOfficialReportRecord {
  recordType: "official_report";
  sourceFileName: string;
  sourceUrl: string;
  sourceUrlType: CeaReportMetadata["sourceUrlType"];
  reportTitle: string;
  reportDate: string;
  worksheetName: string;
  geography: { state: "Odisha"; rowLabel: "STATE TOTAL" };
  sourceExcelRow: number;
  retrievedAt: string;
  metrics: Record<CeaMetricName, CeaOfficialMetric>;
}

const metricDefinitions: Array<{
  name: CeaMetricName;
  column: string;
  label: string;
  unit: CeaOfficialMetric["unit"];
}> = [
  {
    name: "monitoredCapacity",
    column: "H",
    label: "Monitored capacity (MW)",
    unit: "MW",
  },
  {
    name: "todayProgramGeneration",
    column: "I",
    label: "Today's program generation (MU)",
    unit: "MU",
  },
  {
    name: "todayActualGeneration",
    column: "J",
    label: "Today's actual generation (MU)",
    unit: "MU",
  },
  {
    name: "yearToDateProgramGeneration",
    column: "K",
    label: "April 1 till date (2026-27): program generation (MU)",
    unit: "MU",
  },
  {
    name: "yearToDateActualGeneration",
    column: "L",
    label: "April 1 till date (2026-27): actual generation (MU)",
    unit: "MU",
  },
  {
    name: "capacityUnderOutage",
    column: "N",
    label: "Capacity under outage (MW)",
    unit: "MW",
  },
];

function normalizeLabel(label: string): string {
  return label.trim().replace(/\s+/g, " ").toLocaleLowerCase("en-IN");
}

function isValidIsoDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const [, yearText, monthText, dayText] = match;
  const date = new Date(Date.UTC(Number(yearText), Number(monthText) - 1, Number(dayText)));
  return (
    date.getUTCFullYear() === Number(yearText) &&
    date.getUTCMonth() === Number(monthText) - 1 &&
    date.getUTCDate() === Number(dayText)
  );
}

function requireDate(value: string, field: string): void {
  if (!isValidIsoDate(value)) throw new Error(`Invalid ${field}; expected a real YYYY-MM-DD date`);
}

function isValidIsoTimestamp(value: string): boolean {
  const match =
    /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|([+-])(\d{2}):(\d{2}))$/.exec(
      value,
    );
  if (!match || !isValidIsoDate(match[1]!)) return false;
  const hour = Number(match[2]);
  const minute = Number(match[3]);
  const second = Number(match[4]);
  if (hour > 23 || minute > 59 || second > 59) return false;
  if (match[5] !== "Z") {
    const offsetHour = Number(match[7]);
    const offsetMinute = Number(match[8]);
    if (offsetMinute > 59 || offsetHour > 14 || (offsetHour === 14 && offsetMinute !== 0)) {
      return false;
    }
  }
  return Number.isFinite(Date.parse(value));
}

export function parseCeaReport(worksheet: CeaNormalizedWorksheet): CeaOfficialReportRecord {
  const { metadata, headers, rows } = worksheet;
  requireDate(metadata.reportDate, "report date");
  if (!isValidIsoTimestamp(metadata.retrievedAt)) {
    throw new Error("Invalid retrieval timestamp");
  }

  const resolvedHeaders = new Map<CeaMetricName, CeaHeaderCell>();
  for (const definition of metricDefinitions) {
    const matches = headers.filter(
      (header) => normalizeLabel(header.label) === normalizeLabel(definition.label),
    );
    if (matches.length !== 1) {
      throw new Error(
        `${matches.length === 0 ? "Missing" : "Ambiguous"} header for ${definition.name}`,
      );
    }
    if (matches[0]!.column !== definition.column) {
      throw new Error(`Unexpected source column for ${definition.name}`);
    }
    resolvedHeaders.set(definition.name, matches[0]!);
  }

  const targetRows = rows.filter(
    (row) => row.state.trim().toLocaleLowerCase("en-IN") === "odisha" &&
      row.rowLabel.trim().toLocaleUpperCase("en-IN") === "STATE TOTAL",
  );
  if (targetRows.length !== 1) {
    throw new Error(`Expected exactly one Odisha STATE TOTAL row; found ${targetRows.length}`);
  }

  const row = targetRows[0]!;
  if (!Number.isInteger(row.excelRow) || row.excelRow < 1) {
    throw new Error("Invalid source worksheet row number");
  }

  const metrics = {} as Record<CeaMetricName, CeaOfficialMetric>;
  for (const definition of metricDefinitions) {
    const header = resolvedHeaders.get(definition.name)!;
    const column = header.column;
    const sourceValue = row.cells[column];
    if (typeof sourceValue !== "string" || sourceValue.trim() === "") {
      throw new Error(`Missing value for ${definition.name}`);
    }
    if (!/^[-+]?(?:\d+\.?\d*|\.\d+)$/.test(sourceValue.trim())) {
      throw new Error(`Invalid numeric value for ${definition.name}`);
    }
    const value = Number(sourceValue);
    if (!Number.isFinite(value)) throw new Error(`Invalid numeric value for ${definition.name}`);
    metrics[definition.name] = {
      name: definition.name,
      sourceFieldLabel: header.label,
      sourceCellAddress: `${column}${row.excelRow}`,
      sourceValue,
      value,
      unit: definition.unit,
    };
  }

  return {
    recordType: "official_report",
    sourceFileName: metadata.sourceFileName,
    sourceUrl: metadata.sourceUrl,
    sourceUrlType: metadata.sourceUrlType,
    reportTitle: metadata.reportTitle,
    reportDate: metadata.reportDate,
    worksheetName: metadata.worksheetName,
    geography: { state: "Odisha", rowLabel: "STATE TOTAL" },
    sourceExcelRow: row.excelRow,
    retrievedAt: metadata.retrievedAt,
    metrics,
  };
}
