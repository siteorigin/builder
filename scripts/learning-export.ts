/**
 * `npm run learning:export -- --out <new folder> <recordings>...`: validates teacher-mode learning recordings and
 * exports them as fine-tuning examples for the hosted SiteOrigin AI model (#4922, docs/learning-mode.md).
 */
import { EXPORT_FILES, parseExportArgs, runLearningExport } from './learning/export';
import { formatExportReport } from '@agent/learning-export';

const args = parseExportArgs(process.argv.slice(2));
if ('error' in args) {
  console.error(args.error);
  process.exit(2);
}
try {
  const { report, out } = await runLearningExport(args);
  process.stdout.write(formatExportReport(report));
  console.log(
    `\nWrote ${report.totals.exported} examples to ${out}/${EXPORT_FILES.examples}, ${report.totals.routerExamples} router examples to ${EXPORT_FILES.router}, ${report.totals.trajectories} trajectories to ${EXPORT_FILES.trajectories}, and the report to ${EXPORT_FILES.report} and ${EXPORT_FILES.summary}.`
  );
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
}
