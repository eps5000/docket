import type { PlanningDocumentLink } from '@docket/shared';
import { Link } from 'react-router';
import { paths } from '../../lib/paths';

const label = (link: PlanningDocumentLink) => {
  if (link.role === 'prototype') return 'Prototype';
  if (link.role === 'spec') return 'Spec';
  if (link.role === 'plan') return 'Plan';
  return link.name;
};

export function PlanningDocumentLinks({
  itemId,
  documents,
}: {
  itemId: string;
  documents?: readonly PlanningDocumentLink[];
}) {
  if (!documents?.length) return null;
  return (
    <div className="src" data-planning-document-links="">
      Open first:{' '}
      {documents.map((document, index) => (
        <span key={document.document_version_id}>
          {index > 0 && ' · '}
          <a
            href={paths.planningDocument(document.document_version_id, document.name)}
            target="_blank"
            rel="noreferrer"
          >
            {label(document)}
          </a>
        </span>
      ))}{' '}
      · <Link to={`${paths.item(itemId)}?tab=planning`}>All documents</Link>
    </div>
  );
}
