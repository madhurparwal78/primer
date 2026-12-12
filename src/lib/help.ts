// In-app help: one "How to use this page" guide per page, plus the short ⓘ tips placed next to non-obvious controls.
// Copy is for a first-time job seeker: plain words, the real button labels, 3-5 steps, tips of at most 240 characters.

type Page = { guide: { title: string; steps: readonly string[] }; tips: Record<string, string> };

export const HELP = {
  home: {
    guide: {
      title: "How to use this page",
      steps: [
        "Pick how you want to start: Learn a topic, Learn for a job, or Prepare for an interview.",
        "Type a topic and press the arrow, or paste a job description and press Build from job or Prepare me. Primer researches it and makes short cards.",
        "Open More options to set your level and how many minutes a day you have.",
        "Come back each day. Today shows what to do next, and All goals lists everything you started.",
      ],
    },
    tips: {},
  },
  goal: {
    guide: {
      title: "How to use this page",
      steps: [
        "While research runs, the panel shows each step. You can leave the page; it keeps going.",
        "Press Start learning to open today's cards. New this month shows only recent material.",
        "Press Take a test to check yourself against the clock, or Research more to add cards.",
        "The Skill map shows how much of each topic you have mastered. Tap a topic to study only that one.",
        "On job and interview goals, use Practice questions and Mock interview to rehearse.",
      ],
    },
    tips: {},
  },
  feed: {
    guide: {
      title: "How the feed works",
      steps: [
        "Each card teaches one idea. Press Next point to step through its key points.",
        "At the end, press Got it if it made sense or Not yet if it didn't.",
        "Swipe or scroll to the next card, or use the arrow buttons or the J and K keys.",
        "Save keeps a card on your Board. Deeper opens a full article about it.",
        "A session stops on purpose after a few cards. Short daily sessions stick better.",
      ],
    },
    tips: {
      verdict: "Be honest here. Got it and Not yet set your mastery of this topic on the goal page. Topics with more Not yet answers get more cards in later sessions and come first in Review again.",
    },
  },
  questions: {
    guide: {
      title: "How to use this page",
      steps: [
        "Read a question and answer it before you look. Say it out loud or type it in the box; the 30 s and 60 s timers help you practise speed.",
        "Press Reveal outline and compare it with your answer.",
        "Mark it Confident or Practice again, so the next session knows what to bring back.",
        "Use the category chips at the top to practise one kind of question at a time.",
      ],
    },
    tips: {},
  },
  test: {
    guide: {
      title: "How to use this page",
      steps: [
        "Pick the kind of questions, how many, and a time limit, then press Start test.",
        "Answer one question at a time. Flag for review marks one to come back to from the question map.",
        "The test submits itself when the timer hits 0:00, so watch the clock.",
        "Afterwards, rate your written answers against the outline to get your score, then press Practice weak topics.",
      ],
    },
    tips: {},
  },
  article: {
    guide: {
      title: "How to use this page",
      steps: [
        "Primer writes a full article from several sources. The first time, it takes about a minute.",
        "Play the slideshow for a quick overview, then read the article below it.",
        "Numbers in the text link to the sources at the bottom. Open them for more detail.",
        "Press Back to feed to carry on with your session.",
      ],
    },
    tips: {},
  },
  board: {
    guide: {
      title: "How to use this page",
      steps: [
        "Cards you Save in the feed land here, in To explore.",
        "Move a card to In progress or Done by dragging it, or with the status menu on the card.",
        "Open a card to write a note (it saves as you type) or add comments.",
        "Press New note to keep something that isn't a card, like an idea or a link.",
        "Use All, Saved, Liked, My notes and the goal menu to narrow what you see.",
      ],
    },
    tips: {
      columns: "The columns are for your own progress: To explore, In progress, Done. Drag a card across, or pick a status in the menu on the card.",
    },
  },
  resume: {
    guide: {
      title: "How to use this page",
      steps: [
        "Import the resume you already have from a file or pasted text, or start from scratch. Only have a job? Paste it in Tailor to a job and press Learn what this job needs.",
        "Check every section in the editor. It saves as you type, and the preview updates beside it.",
        "Under each bullet, aim for Result, Measure and Method: what changed, by how much, and how.",
        "In Tailor to a job, pick a job and accept only the rewording that is true. Save it as a new version.",
        "Read Resume checks, fix what they flag, then press Download PDF.",
      ],
    },
    tips: {
      tailorScore: "Out of 100: how many of the skills and titles recruiters would search for in this job your resume already shows. The second number is where it could reach if you accept every suggestion.",
      gaps: "Skills this job asks for that your resume doesn't show. Primer won't add them, because claiming them can backfire in an interview. Press Learn this to start a goal and learn one.",
    },
  },
  profiles: {
    guide: {
      title: "How to use this page",
      steps: [
        "Start with the Core group. Those are the sites recruiters for your role check first.",
        "Open a site, then paste your profile or upload it.",
        "Read the score and the list of fixes, starting at the top.",
        "Copy the suggested wording back to the site yourself. Primer never posts for you.",
      ],
    },
    tips: {
      score: "Out of 100: how complete and recruiter-ready the profile you brought in looks, from Primer's checks. Open the site to see each check and what to fix first.",
    },
  },
  jobs: {
    guide: {
      title: "How to use this page",
      steps: [
        "In Search, type the role you want, add a location if you like, and run the search.",
        "Matches lists what it found, best fit first. Use the filters to narrow it to jobs you would take.",
        "Press Save on the ones you like. Dismiss hides the rest.",
        "Saved jobs go to Tracker. Move each one along as you apply, and press Prepare application to get it ready.",
        "You apply on the employer's own site. Primer never submits for you.",
      ],
    },
    tips: {
      fit: "How well this posting matches your resume, from 0 to 100, based on the skills, title and experience it asks for. The lines under the job say why.",
      sources: "The job boards to search. More sources find more jobs but take longer. Sites that forbid automated searching are left off.",
      companyBoards: "Search one company's own careers page. Pick the system it uses, then type the last part of its jobs link, like stripe in boards.greenhouse.io/stripe.",
      daily: "Primer runs this search again once a day and marks new matches, so you only need to check back.",
      salary: "Many postings don't state pay, so a salary filter hides them. Tick Include jobs with no salary listed to keep them. Amounts are per year, in the currency you pick.",
    },
  },
  trends: {
    guide: {
      title: "How to use this page",
      steps: [
        "Set your target role and region in Settings, so the trends match the jobs you want.",
        "Top skills shows the share of recent postings that ask for each skill, and how that changed.",
        "You vs the top lists which of those skills your resume shows and which are missing.",
        "Learn a missing skill, or add it to your resume if you already have it under another name.",
      ],
    },
    tips: {},
  },
  stories: {
    guide: {
      title: "How stories work",
      steps: [
        "Tell one real situation in four parts: Situation, Task, Action and Result. Keep the Action about what you did, and end the Result with a number: time saved, money, errors, users.",
        "Aim for 8 to 12 stories. Most \"tell me about a time…\" questions come back to about ten themes, like conflict, failure or leadership, and one story can answer several.",
        "Tag each story with the skills it shows. Mock interview asks about the skills you have the fewest stories for, and the practice questions in your feed draw on your stories.",
        "To start, press Draft from my resume and fill in each [add detail], or Write one myself about a time you fixed something that was broken. Answers that went well in Mock are worth writing down here.",
      ],
    },
    tips: {},
  },
  mock: {
    guide: {
      title: "How to use this page",
      steps: [
        "Pick a round, like Behavioral or Technical, and how many questions, then press Start mock.",
        "Write each answer as you would say it. Aim to finish inside two minutes.",
        "Read the rubric score, then answer the follow-up question or skip it.",
        "Press Finish and see overall for your total. Do 3 to 5 mocks and watch the trend.",
      ],
    },
    tips: {
      scoreScale: "Each skill in the rubric gets 0 to 5, where 0 means not attempted and 5 is the strongest answer. The total out of 100 combines them. Watch the total across mocks rather than one score.",
    },
  },
  settings: {
    guide: {
      title: "How to use this page",
      steps: [
        "Under What you're aiming for, set your target role, level and region. Jobs, Trends and interview prep use them.",
        "Pick a Theme that is easy on your eyes.",
        "Delete all my data clears everything you made but keeps your account.",
      ],
    },
    tips: {
      aiEngine: "The AI model Primer's background worker uses to research topics, write cards and suggest wording. A model on this machine keeps your data local but is slower than a hosted one.",
      cleanup: "Safe to run any time. It removes only cards no goal uses, their articles and explainers, expired search results and old research logs. Goals, progress, resumes and stories stay.",
    },
  },
} as const satisfies Record<string, Page>;

export type HelpPage = keyof typeof HELP;
/** "page.tip" for every tip in HELP, so a missing or misspelt id fails tsc. */
export type TipId = { [P in HelpPage]: `${P}.${keyof (typeof HELP)[P]["tips"] & string}` }[HelpPage];

export function tipText(id: TipId): string {
  const [page, key] = id.split(".") as [HelpPage, string];
  return (HELP[page].tips as Record<string, string>)[key];
}
