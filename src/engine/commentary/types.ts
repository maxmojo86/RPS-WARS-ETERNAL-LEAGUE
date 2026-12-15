import {
  AthleteProfile,
  CoachState,
  CommentaryLine,
  CommentatorId,
  CommentatorMemory,
  EliminationEvent,
  FactionId,
  FactionStanding,
  MatchArchiveRecord,
  SocialPost,
  StrategicEvent,
} from '../../types/league';

export interface CommentatorMeta {
  id: CommentatorId;
  name: string;
  shortName: string;
  role: string;
  accentHex: string;
  voicePitch: number;
  voiceRate: number;
}

export const COMMENTATORS: Record<CommentatorId, CommentatorMeta> = {
  vance: {
    id: 'vance',
    name: 'Vance Sterling',
    shortName: 'Vance',
    role: 'Play-by-Play',
    accentHex: '#38BDF8',
    voicePitch: 1.02,
    voiceRate: 1.09,
  },
  mara: {
    id: 'mara',
    name: 'Dr. Mara Chen',
    shortName: 'Dr. Chen',
    role: 'Tactical Analyst',
    accentHex: '#A78BFA',
    voicePitch: 1.18,
    voiceRate: 1.03,
  },
  brix: {
    id: 'brix',
    name: 'Brix Kowalski',
    shortName: 'Brix',
    role: 'Color Analyst',
    accentHex: '#F59E0B',
    voicePitch: 0.84,
    voiceRate: 1.06,
  },
};

export interface CommentaryContext {
  season: number;
  week: number;
  matchInWeek: number;
  standings: Record<FactionId, FactionStanding>;
  coaches: Record<FactionId, CoachState>;
  athletes: AthleteProfile[];
  memory: CommentatorMemory;
  recentArchives: MatchArchiveRecord[];
  isSeasonFinale?: boolean;
  seasonChampion?: { season: number; champion: FactionId; points: number } | null;
}

/**
 * Modular Commentary Provider Interface.
 *
 * The default implementation (`ProceduralCommentaryProvider`) runs 100% locally
 * using structured templates and IndexedDB historical memory.
 * A future Gemini-backed provider can implement this exact interface without
 * modifying the battle simulation, league controller, or 3D broadcast engine.
 */
export interface ICommentaryProvider {
  readonly providerName: string;

  generatePreMatchIntro(ctx: CommentaryContext): CommentaryLine[];

  generateEliminationCall(
    event: EliminationEvent,
    ctx: CommentaryContext,
  ): CommentaryLine;

  generateStrategicCall(
    event: StrategicEvent,
    ctx: CommentaryContext,
  ): CommentaryLine | null;

  generateMidMatchColor(
    clock: number,
    counts: Record<FactionId, number>,
    overtimeActive: boolean,
    ctx: CommentaryContext,
  ): CommentaryLine;

  generateVictoryCall(
    archive: MatchArchiveRecord,
    ctx: CommentaryContext,
  ): CommentaryLine;

  generatePostMatchPanel(
    archive: MatchArchiveRecord,
    ctx: CommentaryContext,
  ): CommentaryLine[];

  generateSocialBurst(
    trigger:
      | { type: 'pre_match' }
      | { type: 'elimination'; event: EliminationEvent }
      | { type: 'victory'; archive: MatchArchiveRecord },
    ctx: CommentaryContext,
  ): SocialPost[];
}
