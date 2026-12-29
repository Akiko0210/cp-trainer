import type { Duel } from "@/lib/arena-queries";
import { Avatar, shortName } from "./guild-ui";
import Versus, { VersusResult, type VersusSide } from "./Versus";

/* A duel between two people, as the shared versus row. */

/** Faces by user id. Anyone missing falls back to their initial. */
export type Faces = Map<number, string | null>;

type Props = { duel: Duel; meId: number; faces: Faces };

/** The viewer is always on the left, as in a team duel. */
function sides({ duel, meId, faces }: Props): { one: VersusSide; two: VersusSide } {
  const side = (id: number, display_name: string | null, points: number): VersusSide => ({
    id,
    name: shortName({ display_name }),
    mark: <Avatar user={{ avatar_url: faces.get(id), display_name }} size={32} />,
    points,
  });
  const a = side(duel.challenger_id, duel.challenger_name, duel.challenger_points);
  const b = side(duel.opponent_id, duel.opponent_name, duel.opponent_points);
  return b.id === meId ? { one: b, two: a } : { one: a, two: b };
}

/** The viewer's own duel, at any stage. */
export default function DuelVersus(props: Props) {
  const { duel } = props;
  const live = duel.status === "active";
  const finished = duel.status === "finished";
  return (
    <Versus
      {...sides(props)}
      winner={finished ? duel.winner_id : null}
      scored={duel.mode === "bullet" && (live || finished)}
      live={live}
    />
  );
}

export function DuelResult(props: Props) {
  const { duel } = props;
  return (
    <VersusResult
      {...sides(props)}
      winner={duel.winner_id}
      mode={duel.mode}
      durationS={duel.duration_s}
      finishedAt={duel.finished_at}
      conceded={duel.finish_reason === "forfeit"}
      solvedInMs={
        duel.winning_submitted_at && duel.started_at
          ? Date.parse(duel.winning_submitted_at) - Date.parse(duel.started_at)
          : null
      }
    />
  );
}
