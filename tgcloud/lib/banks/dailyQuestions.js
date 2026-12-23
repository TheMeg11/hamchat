// The 1000 questions of the day: 20 topics of 50 each. The order matters:
// dailyQuestion.js steps through it so that consecutive days change topic.
// Keep the total at 1000; replace a question in place instead of removing it.
import PART1 from './dailyQuestions1.js';
import PART2 from './dailyQuestions2.js';
import PART3 from './dailyQuestions3.js';

export const DAILY_QUESTIONS = [...PART1, ...PART2, ...PART3];
