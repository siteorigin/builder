import { seoReportSteps } from '../../seo-report';
import { answers } from '../protocol';
import { seoReport } from './seo-report';

export default answers(seoReport, function* ({ day }, { state }) {
  return yield* seoReportSteps(state, day);
});
