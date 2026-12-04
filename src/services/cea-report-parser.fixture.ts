import type { CeaNormalizedWorksheet } from "./cea-report-parser.ts";

/** Small synthetic normalized fixture based only on user-confirmed screenshot values. */
export const odishaCeaReportFixture: CeaNormalizedWorksheet = {
  metadata: {
    sourceFileName: "dgr2-2026-10-20.xls",
    sourceUrl: "https://npp.gov.in/publishedReports",
    // This identifies the NPP reports listing page, not a direct XLS download URL.
    sourceUrlType: "published_reports_page",
    reportTitle:
      "Region Wise, State Wise, Sector Wise, Type Wise, Station Wise, Unit Wise Generation Report",
    reportDate: "2026-10-20",
    worksheetName: "OPM1_2",
    retrievedAt: "2026-10-23T10:00:00.000Z",
  },
  headers: [
    { column: "H", label: "Monitored capacity (MW)" },
    { column: "I", label: "Today's program generation (MU)" },
    { column: "J", label: "Today's actual generation (MU)" },
    { column: "K", label: "April 1 till date (2026-27): program generation (MU)" },
    { column: "L", label: "April 1 till date (2026-27): actual generation (MU)" },
    { column: "M", label: "Coal stock in days" },
    { column: "N", label: "Capacity under outage (MW)" },
  ],
  rows: [
    {
      excelRow: 1286,
      state: "Odisha",
      rowLabel: "STATE TOTAL",
      // H1286-L1286 and N1286 were confirmed in the user's screenshot.
      cells: {
        H: "12104.55",
        I: "244.65",
        J: "235.68",
        K: "44018.66",
        L: "42717.33",
        N: "0.00",
      },
    },
  ],
};
