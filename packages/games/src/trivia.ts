import { createSeededRng, type GameEngine, type GameMoveResult } from './index.js';

export interface TriviaQuestion {
  readonly id: string;
  readonly prompt: string;
  readonly options: readonly string[];
  readonly correctIndex: number;
}

const QUESTION_BANK: readonly TriviaQuestion[] = [
  {
    id: 'q1',
    prompt: 'Which spice gives traditional Rogan Josh its vibrant crimson color without excessive heat?',
    options: ['Kashmiri Mirch', 'Turmeric', 'Cardamom', 'Fenugreek'],
    correctIndex: 0,
  },
  {
    id: 'q2',
    prompt: 'Lucknowi Galouti Kebab was famously invented for Nawab Wajid Ali Shah because it:',
    options: ['Melts in the mouth', 'Uses bamboo skewers', 'Is baked in clay jars', 'Is always sweet'],
    correctIndex: 0,
  },
  {
    id: 'q3',
    prompt: 'What is "Dum" cooking in Awadhi Biryani?',
    options: ['Deep frying in ghee', 'Slow steaming in a sealed pot', 'Flame grilling over oak', 'Flash boiling'],
    correctIndex: 1,
  },
  {
    id: 'q4',
    prompt: 'Which dairy ingredient forms the base of classic Gulab Jamun dumplings?',
    options: ['Ricotta', 'Khoya (milk solids)', 'Goat milk curd', 'Ghee foam'],
    correctIndex: 1,
  },
  {
    id: 'q5',
    prompt: 'Tamarind pulp gives Pani Puri water its signature:',
    options: ['Smoky bitterness', 'Tangy sweetness', 'Mint cooling only', 'Creamy richness'],
    correctIndex: 1,
  },
  {
    id: 'q6',
    prompt: 'Which wood or vessel is used to smoke-infuse Dal Bukhara overnight?',
    options: ['Charcoal tandoor glow (Dhungar)', 'Bamboo pipe', 'Copper lid', 'Stone mortar'],
    correctIndex: 0,
  },
  {
    id: 'q7',
    prompt: 'What does "Kulhad" refer to when ordering Masala Chai?',
    options: ['Fresh ginger slice', 'Single-use earthen clay cup', 'Star anise', 'Roasted cardamom'],
    correctIndex: 1,
  },
  {
    id: 'q8',
    prompt: 'Kasuri Methi used as a finishing herb in Butter Chicken is dried:',
    options: ['Cilantro leaf', 'Fenugreek leaf', 'Curry leaf', 'Mint blossom'],
    correctIndex: 1,
  },
  {
    id: 'q9',
    prompt: 'Which grain forms a traditional crisp South Indian Dosa batter along with urad dal?',
    options: ['Parboiled rice', 'Barley', 'Millet flour', 'Rye'],
    correctIndex: 0,
  },
  {
    id: 'q10',
    prompt: 'Kesar Pista Kulfi is flavored primarily with saffron and:',
    options: ['Walnut', 'Pistachio', 'Pecan', 'Pine nut'],
    correctIndex: 1,
  },
];

export interface TriviaState {
  readonly kind: 'trivia';
  readonly seed: number;
  readonly playerIds: readonly string[];
  readonly questions: readonly TriviaQuestion[];
  readonly currentRound: number;
  readonly answersByRound: Readonly<Record<number, Readonly<Record<string, number>>>>;
  readonly scores: Readonly<Record<string, number>>;
  readonly streaks: Readonly<Record<string, number>>;
  readonly winnerId: string | null;
  readonly finished: boolean;
}

export interface TriviaMove {
  readonly optionIndex: number;
}

export class TriviaEngine implements GameEngine<TriviaState, TriviaMove> {
  readonly type = 'trivia' as const;

  init(seed: number, playerIds: readonly string[]): TriviaState {
    const rng = createSeededRng(seed);
    const pool = [...QUESTION_BANK];
    for (let i = pool.length - 1; i > 0; i -= 1) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = pool[i];
      const swap = pool[j];
      if (tmp !== undefined && swap !== undefined) {
        pool[i] = swap;
        pool[j] = tmp;
      }
    }
    const picked = pool.slice(0, 5);
    const scores: Record<string, number> = {};
    const streaks: Record<string, number> = {};
    for (const id of playerIds) {
      scores[id] = 0;
      streaks[id] = 0;
    }

    return {
      kind: 'trivia',
      seed,
      playerIds: [...playerIds],
      questions: picked,
      currentRound: 0,
      answersByRound: {},
      scores,
      streaks,
      winnerId: null,
      finished: false,
    };
  }

  applyMove(
    state: TriviaState,
    playerId: string,
    move: TriviaMove,
  ): GameMoveResult<TriviaState> {
    if (state.finished) {
      return { ok: false, state, reason: 'Trivia match already finished' };
    }
    if (!state.playerIds.includes(playerId)) {
      return { ok: false, state, reason: 'Player is not in this game room' };
    }
    const q = state.questions[state.currentRound];
    if (q === undefined) {
      return { ok: false, state, reason: 'Invalid question round' };
    }
    if (!Number.isInteger(move.optionIndex) || move.optionIndex < 0 || move.optionIndex >= q.options.length) {
      return { ok: false, state, reason: 'Invalid answer option index' };
    }
    const roundAnswers = state.answersByRound[state.currentRound] ?? {};
    if (roundAnswers[playerId] !== undefined) {
      return { ok: false, state, reason: 'Already answered this round' };
    }

    const updatedRound = { ...roundAnswers, [playerId]: move.optionIndex };
    const isCorrect = move.optionIndex === q.correctIndex;
    const prevStreak = state.streaks[playerId] ?? 0;
    const nextStreak = isCorrect ? prevStreak + 1 : 0;
    const roundPoints = isCorrect ? 20 + Math.min(15, prevStreak * 5) : 0;

    const nextScores: Record<string, number> = {
      ...state.scores,
      [playerId]: (state.scores[playerId] ?? 0) + roundPoints,
    };
    const nextStreaks: Record<string, number> = {
      ...state.streaks,
      [playerId]: nextStreak,
    };

    const allAnswered = state.playerIds.every((pid) => updatedRound[pid] !== undefined);
    const nextRound = allAnswered ? state.currentRound + 1 : state.currentRound;
    const finished = nextRound >= state.questions.length;

    let winnerId: string | null = null;
    if (finished) {
      let bestScore = -1;
      for (const pid of state.playerIds) {
        const s = nextScores[pid] ?? 0;
        if (s > bestScore) {
          bestScore = s;
          winnerId = pid;
        }
      }
    }

    return {
      ok: true,
      state: {
        ...state,
        currentRound: finished ? state.questions.length - 1 : nextRound,
        answersByRound: { ...state.answersByRound, [state.currentRound]: updatedRound },
        scores: nextScores,
        streaks: nextStreaks,
        winnerId,
        finished,
      },
    };
  }

  isFinished(state: TriviaState): boolean {
    return state.finished;
  }
}

export function redactTriviaState(state: TriviaState): Omit<TriviaState, 'questions'> & {
  readonly questions: ReadonlyArray<{
    readonly id: string;
    readonly prompt: string;
    readonly options: readonly string[];
    readonly correctIndex?: number | undefined;
  }>;
} {
  return {
    ...state,
    questions: state.questions.map((q, idx) => ({
      id: q.id,
      prompt: q.prompt,
      options: q.options,
      ...(state.finished || idx < state.currentRound ? { correctIndex: q.correctIndex } : {}),
    })),
  };
}
