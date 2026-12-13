import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router';
import { Button, Card, ErrorState, Skeleton } from '../../components/kit';
import { apiClient } from '../../app/queryClient';
import { ApiError } from '../../lib/api';
import { contentUrl, DocumentPreview } from '../dialogs/DocumentViewer';
import '../screens.css';

/** A separate tab keeps the approval dialog and its draft mounted in the opener. */
export function PlanningDocumentPage() {
  const { versionId } = useParams();
  const query = useQuery({
    queryKey: ['document', versionId],
    queryFn: () => apiClient['documents.get']({ params: { versionId: versionId! } }),
    enabled: !!versionId,
  });
  const name = query.data?.name ?? 'Planning document';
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
            {query.data && (
              <a className="btn" href={contentUrl(versionId)} download={name}>
                Download
              </a>
            )}
            <Button onClick={() => window.close()}>Close tab</Button>
          </div>
        </header>
        {query.isPending ? (
          <Skeleton lines={4} label="Loading document" />
        ) : query.isError ? (
          <ErrorState
            error={
              query.error instanceof ApiError && query.error.status === 404
                ? { code: 'not_found', message: 'Document not found. Check the link.' }
                : query.error
            }
          />
        ) : (
          <DocumentPreview doc={{ versionId, ...query.data }} />
        )}
      </Card>
    </main>
  );
}
