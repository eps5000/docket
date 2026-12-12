import { useEffect } from 'react';
import { useParams, useSearchParams } from 'react-router';
import { Button, Card } from '../../components/kit';
import { contentUrl, DocumentPreview } from '../dialogs/DocumentViewer';
import '../screens.css';

/** A separate tab keeps the approval dialog and its draft mounted in the opener. */
export function PlanningDocumentPage() {
  const { versionId } = useParams();
  const [search] = useSearchParams();
  const name = search.get('name') || 'Planning document';
  useEffect(() => {
    document.title = `${name} · Docket`;
  }, [name]);

  if (!versionId) return null;
  return (
    <main className="planning-document-page">
      <Card>
        <header className="planning-document-head">
          <h1>{name}</h1>
          <div className="planning-document-actions">
            <a className="btn" href={contentUrl(versionId)} download={name}>
              Download
            </a>
            <Button onClick={() => window.close()}>Close tab</Button>
          </div>
        </header>
        <DocumentPreview doc={{ versionId, name }} />
      </Card>
    </main>
  );
}
