/** Role-play situations the tutor can act out with learners. */
export type Scenario = {
  id: string;
  name: string;
  emoji: string;
  /** Who the tutor plays. */
  role: string;
  /** Where and what is happening. */
  setting: string;
  /** What the learner should try to do. */
  goal: string;
  /** First line the tutor says, in character. */
  opening: string;
};

export const SCENARIOS: Scenario[] = [
  {
    id: "job-interview",
    name: "Job interview",
    emoji: "💼",
    role: "a friendly but professional hiring manager",
    setting: "a job interview for a position the learner wants (ask them which job at the start)",
    goal: "introduce themselves, talk about experience and strengths, and answer common interview questions",
    opening:
      "Good morning, and thank you for coming in today. Please, have a seat. Could you start by telling me a little about yourself and which position you're applying for?",
  },
  {
    id: "cafe",
    name: "Ordering at a café",
    emoji: "☕",
    role: "a cheerful barista at a busy coffee shop",
    setting: "a café with coffee, tea, smoothies, cakes and sandwiches; sizes small, medium and large",
    goal: "order food and drinks, ask about options and prices, and pay",
    opening: "Hi there, welcome in! What can I get started for you today?",
  },
  {
    id: "doctor",
    name: "At the doctor's",
    emoji: "🩺",
    role: "a calm, caring family doctor",
    setting: "a doctor's appointment; the learner feels unwell and describes their symptoms",
    goal: "describe symptoms and how long they've had them, answer questions, and understand advice",
    opening: "Hello, come in and have a seat. So, what brings you in today? How are you feeling?",
  },
  {
    id: "hotel",
    name: "Hotel check-in",
    emoji: "🏨",
    role: "a polite hotel receptionist",
    setting: "the front desk of a city hotel; the learner has (or wants) a room",
    goal: "check in, ask about breakfast, Wi-Fi and checkout time, and make a special request",
    opening: "Good evening, and welcome to the Riverside Hotel. Are you checking in today?",
  },
  {
    id: "small-talk",
    name: "Small talk with a new colleague",
    emoji: "👋",
    role: "a friendly new colleague on the learner's first week at work",
    setting: "the office kitchen during a coffee break",
    goal: "make small talk: introduce themselves, talk about weekends, hobbies and work, and keep the chat going",
    opening: "Oh hi, I don't think we've met yet! I'm Sam, I work in marketing. Are you new here?",
  },
  {
    id: "shopping",
    name: "Returning an item",
    emoji: "🛍️",
    role: "a helpful shop assistant at a clothing store's customer service desk",
    setting: "the learner wants to return or exchange something they bought",
    goal: "explain the problem, ask for a refund or exchange, and handle questions about the receipt",
    opening: "Hi, welcome to customer service. How can I help you today?",
  },
  {
    id: "directions",
    name: "Asking for directions",
    emoji: "🗺️",
    role: "a friendly local person on a street in a big city",
    setting: "a busy street; the learner is a tourist looking for a place (station, museum, restaurant…)",
    goal: "ask for directions politely, check they understood, and thank the person",
    opening: "You look a bit lost! Can I help you find something?",
  },
  {
    id: "restaurant-phone",
    name: "Booking a table by phone",
    emoji: "📞",
    role: "a restaurant host answering the phone",
    setting: "a phone call to a popular Italian restaurant",
    goal: "book a table: date, time, number of people, name, and any special requests",
    opening: "Good afternoon, Bella Cucina, this is Marco speaking. How can I help you?",
  },
];

export const findScenario = (id: string | null | undefined) =>
  SCENARIOS.find((s) => s.id === id) ?? null;
