import type { ItemDetailResponse } from '@docket/shared';
import { EmptyState, Section } from '../../../components/kit';
import { DocumentList } from './DocumentsSection';

type Item = ItemDetailResponse['item'];

/** These are pointers to existing records, not inferred type fields. */
export function TypeSpecificSection({ item }: { item: Item }) {
  switch (item.type) {
    case 'Exploration':
      return <ExplorationDetails item={item} />;
    case 'Design':
      return <DesignDetails item={item} />;
    case 'Release':
      return <ReleaseDetails item={item} />;
    default:
      return null;
  }
}

function ExplorationDetails({ item }: { item: Item }) {
  const findings = item.documents.filter((doc) =>
    /findings?|recommendation|report/i.test(doc.name),
  );
  // Closing an Exploration stores its findings as the status-change reason. The
  // item API currently exposes the recent event, but not the stored field.
  const closing = item.recent_events.find(
    (event) => event.type === 'item.status_changed' && /\bto done: /i.test(event.summary),
  );
  const closingText = closing?.summary.match(/\bto done: (.+)$/i)?.[1];
  return (
    <Section sectionKey="exploration-records" title="Exploration findings and recommendation">
      {findings.length > 0 && <DocumentList docs={findings} />}
      {closingText && (
        <div className="lrow">
          <span className="src">Closing record</span>
          <span>{closingText}</span>
        </div>
      )}
      {findings.length === 0 && !closingText && (
        <EmptyState text="No findings document or closing record is visible here." />
      )}
    </Section>
  );
}

function DesignDetails({ item }: { item: Item }) {
  const documents = item.documents.filter(
    (doc) => doc.kind !== 'brief' && doc.kind !== 'import_report',
  );
  const requests = item.checklist.human_review;
  const question = item.open_question;
  return (
    <Section sectionKey="design-records" title="Design records">
      <h4>Documents for review</h4>
      {documents.length > 0 ? (
        <DocumentList docs={documents} />
      ) : (
        <EmptyState text="No design documents recorded." />
      )}
      <h4>Requested decisions</h4>
      {requests.length > 0 ? (
        requests.map((request) => (
          <div className="lrow" key={request.id}>
            <span className="grow">{request.text}</span>
            <span className="src">{request.state}</span>
          </div>
        ))
      ) : (
        <EmptyState text="No owner decision requested." />
      )}
      <h4>Latest question and answer</h4>
      {question ? (
        <div>
          <div className="lrow">{question.text}</div>
          <div className="lrow">{question.answer ?? 'Awaiting an answer.'}</div>
        </div>
      ) : (
        <EmptyState text="No question recorded." />
      )}
    </Section>
  );
}

function CheckRows({ checks }: { checks: Item['checklist']['checks'] }) {
  return checks.map((check) => (
    <div className="release-checkrow" key={check.id} data-release-detail-check={check.id}>
      <span>{check.text}</span>
      <span className="src">
        {check.state === 'pass'
          ? 'Passed'
          : check.state === 'fail'
            ? 'Failed'
            : check.state === 'skipped'
              ? 'Skipped'
              : 'Not run'}
      </span>
      {check.evidence && (
        <span className="src release-evidence" data-check-evidence>
          {check.evidence}
        </span>
      )}
    </div>
  ));
}

function WorkRows({ steps }: { steps: Item['checklist']['work'] }) {
  return steps.map((step) => (
    <div className="release-checkrow" key={step.id}>
      <span>{step.text}</span>
      <span className="src">{step.state}</span>
    </div>
  ));
}

function ReleaseDetails({ item }: { item: Item }) {
  const journeys = item.checklist.checks.filter((check) =>
    /journey|end.to.end|smoke|integrat/i.test(check.text),
  );
  const journeySteps = item.checklist.work.filter((step) =>
    /journey|end.to.end|smoke|integrat/i.test(step.text),
  );
  const coverage = item.checklist.checks.filter((check) => /coverage/i.test(check.text));
  const coverageDocs = item.documents.filter((doc) => /coverage/i.test(doc.name));
  return (
    <Section sectionKey="release-records" title="Release journeys and coverage">
      <h4>Integrated journeys</h4>
      {journeys.length > 0 && <CheckRows checks={journeys} />}
      {journeySteps.length > 0 && <WorkRows steps={journeySteps} />}
      {journeys.length === 0 && journeySteps.length === 0 && (
        <EmptyState text="No integrated journey check recorded." />
      )}
      <h4>Coverage result</h4>
      {coverage.length > 0 && <CheckRows checks={coverage} />}
      {coverageDocs.length > 0 && <DocumentList docs={coverageDocs} />}
      {coverage.length === 0 && coverageDocs.length === 0 && (
        <EmptyState text="No coverage result recorded." />
      )}
    </Section>
  );
}
