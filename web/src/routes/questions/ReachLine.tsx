import type { QuestionReach } from '@docket/shared';
import { useBootstrap } from '../../app/useBootstrap';
import { Chip } from '../../components/kit';
import './rule.css';

/** The project an item belongs to: its ID without the number. */
const projectOf = (itemId: string) => itemId.slice(0, itemId.lastIndexOf('-'));

/** The project's name as the shell shows it; its key until the projects are read. */
export function useProjectName(key: string | null): string | null {
  const boot = useBootstrap();
  if (key === null) return null;
  // A page whose read failed or is partial still names the project by its key.
  const projects = boot.data?.projects as
    readonly { key: string; short_name: string }[] | undefined;
  return projects?.find((p) => p.key === key)?.short_name ?? key;
}

/** "everything in Recipe App" or "every project": how far a rule reaches. */
export const ruleWhere = (reach: 'project' | 'all', project: string | null) =>
  reach === 'all' ? 'every project' : `everything in ${project ?? 'this project'}`;

/**
 * How far the answer reaches, said before the owner answers (DKT-653; UI_SPEC
 * §6.3, questions window): this ticket, this epic, the project or every project. A rule says
 * that it sets one; inside its step, once the owner picks *Only this epic*,
 * the line says that instead (`rule.css` shows one of the two). A question
 * asked before reaches were recorded says so, and where its answer is kept.
 */
export function ReachLine({
  reach,
  ticketId,
}: {
  /** Null: an older question, "Reach not recorded". */
  reach: QuestionReach | null;
  /** The ticket or epic that asked. */
  ticketId: string;
}) {
  const project = useProjectName(reach === 'project' ? projectOf(ticketId) : null);
  switch (reach) {
    case null:
      return (
        <>
          <Chip>Reach not recorded</Chip>
          <span className="qw-reach-note">
            The agent asked this before Docket recorded how far an answer reaches. Your answer is
            kept on {ticketId}.
          </span>
        </>
      );
    case 'ticket':
      return <Chip>Applies to this ticket only</Chip>;
    case 'epic':
      return <Chip>Applies to this epic only</Chip>;
    default:
      return (
        <>
          <Chip className="qw-rule-chip qw-reach-rule">
            Sets a rule for {ruleWhere(reach, project)}
          </Chip>
          <Chip className="qw-reach-narrowed">Applies to this epic only</Chip>
        </>
      );
  }
}
