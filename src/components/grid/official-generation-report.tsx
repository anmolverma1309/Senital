import { odishaCeaReportFixture } from "@/services/cea-report-parser.fixture";
import { parseCeaReport } from "@/services/cea-report-parser";

const report = parseCeaReport(odishaCeaReportFixture);
const formattedReportDate = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "UTC",
}).format(new Date(`${report.reportDate}T00:00:00.000Z`));

export function OfficialGenerationReport() {
  return (
    <section className="panel p-4 sm:p-5" aria-labelledby="official-report-title">
      <div className="flex flex-col gap-3 border-b border-border/60 pb-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <p className="hud-label">Odisha · Generation and outage summary</p>
          <h2 id="official-report-title" className="mt-1 text-xl font-display font-semibold">
            Official report — fixture data, not live telemetry
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Report date:{" "}
            <time dateTime={report.reportDate} className="font-mono font-semibold text-foreground">
              {formattedReportDate}
            </time>
            <span className="mx-2">·</span>
            Worksheet {report.worksheetName}
          </p>
        </div>
        <a
          className="text-sm text-primary underline underline-offset-4"
          href={report.sourceUrl}
          target="_blank"
          rel="noreferrer"
        >
          NPP published-reports page
        </a>
      </div>

      <p className="mt-3 max-w-4xl text-xs leading-5 text-muted-foreground">
        Normalized local fixture based on the listed report and user-confirmed cells. This link is
        the reports listing page, not a direct download. The displayed figures are dated report
        values; they do not update this digital twin or affect forecasts, risk scores, alerts, or
        recommendations.
      </p>
      <p className="mt-2 text-xs leading-5 text-muted-foreground">
        Cell addresses were manually confirmed from screenshots; the original XLS workbook has not
        been parsed automatically.
      </p>

      <dl className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {Object.values(report.metrics).map((metric) => (
          <div key={metric.name} className="rounded-lg border border-border/60 bg-background/30 p-3">
            <dt className="text-xs leading-5 text-muted-foreground">{metric.sourceFieldLabel}</dt>
            <dd className="mt-1 font-mono text-lg font-semibold tabular-nums">
              {metric.sourceValue} <span className="text-sm text-muted-foreground">{metric.unit}</span>
            </dd>
            <dd className="mt-1 text-[10px] font-mono text-muted-foreground">
              Source cell {metric.sourceCellAddress}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
