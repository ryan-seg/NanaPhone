import {
  $, NanaCore, esc, ref, update, push, remove, onValue, query, limitToLast
} from "./nana-core.js?v=2.9.54";

const {
  CONFIG, SERVICE_TOKEN, PORTAL_NODE_ID, role, activeFamilyMember,
  basePath, db, refs, settings, state, hooks
} = NanaCore;

let savedChatScrollTop = null;
let forceScrollBottomNextRender = false;
let chatIntersectionObserver = null;
let keyboardHideTimer = null;
let lastKeyTapMs = 0;
let lastLetterTapMs = 0;
let recentLetterTimes = [];
let lastKeyChar = null;
let lastChatSendMs = 0;
let lastRenderedKbLayout = null;
let lastRenderedReadAloud = null;
const pendingReadMarks = new Set();

// --- NANA'S PERSONALIZED TYPO & RUN-TOGETHER WORD AUTO-FIXER ---
const NANA_TYPO_MAP = {
  // Pronouns & common 'l' for 'I' substitutions
  "l": "I", "i": "I", "im": "I'm", "iam": "I am", "lam": "I am", "ian": "I am", "lan": "I am",
  "ido": "I do", "ldo": "I do", "lhope": "I hope", "ihope": "I hope", "dohope": "do hope",
  "lhave": "I have", "ihave": "I have", "lwill": "I will", "iwill": "I will",
  "ljust": "I just", "ijust": "I just", "lfeel": "I feel", "ifeel": "I feel",
  "ltook": "I took", "lthink": "I think", "lcan": "I can", "lknow": "I know",
  "lwishyou": "I wish you", "hopeyou": "hope you", "allhave": "all have",
  "withyou": "with you", "withme": "with me", "inthed": "in the", "inthe": "in the", "onthe": "on the",
  "tothe": "to the", "fothe": "for the", "forthe": "for the", "inhere": "in here",
  "toknow": "to know", "tkono": "to know", "tkoono": "to know",
  "loveyou": "love you", "loveyouboth": "love you both", "loveyouboths": "love you both",
  "lovemum": "love Mum", "lovenana": "love Nana", "somuch": "so much", "mumuch": "much",
  "lotsof": "lots of", "oflove": "of love", "lotsoflove": "lots of love",
  "loys": "lots", "loyts": "lots", "lotts": "lots", "lotttss": "lots",
  // Historical run-togethers from Nana's messages
  "ryanand": "Ryan and", "itvwas": "it was", "ltwas": "it was", "itis": "it is", "lts": "it's",
  "anhis": "and his", "allmy": "all my", "hadsome": "had some", "areally": "a really",
  "massesof": "masses of", "somany": "so many", "theyare": "they are", "itall": "it all",
  "mydarlings": "my darlings", "nanaxxxxx": "Nana xxxxx", "nanaxxxxxxxx": "Nana xxxxxxxx",
  "nanaxxxxxxxxx": "Nana xxxxxxxxx", "xxxxxxxxxxxxxc": "xxxxxxxxxxxxx",
  // Common single-letter slips & neighbor hits
  "goog": "good", "goood": "good", "goodnews": "good news",
  "jusr": "just", "sust": "just", "thar": "that", "tht": "that", "tat": "that", "tha": "that", "tthat": "that",
  "fot": "for", "forr": "for", "yiu": "you", "yout": "your", "yoiur": "your", "yoryoiur": "your",
  "wou": "you", "yo": "you", "tu": "to", "nd": "and", "ut": "but", "ny": "my", "gid": "God",
  "tis": "this", "thi": "this", "thhis": "this", "afrer": "after", "wether": "weather",
  "thankks": "thanks", "tseem": "seem", "begining": "beginning", "succesful": "successful",
  "diffference": "difference", "tomorro": "tomorrow", "pocketr": "pocket", "migh": "might",
  "mighht": "might", "sill": "will", "wiiii": "will", "wiill": "will", "wil": "will",
  "meer": "meet", "dib": "did", "mun": "Mum", "anum": "Mum", "uum": "Mum", "nan": "Nana",
  "amso": "am so", "aso": "am so", "quie": "quite", "abit": "a bit", "alls": "all is",
  "cerai": "certain", "certa": "certain", "eveng": "evening", "eeniipgz": "evening",
  "enjo": "enjoy", "ennjoy": "enjoy", "enejoyed": "enjoyed", "ebjoy": "enjoy", "dnjoy": "enjoy", "njoy": "enjoy",
  "aftenoon": "afternoon", "ahternoon": "afternoon", "ahternoonsleep": "afternoon sleep",
  "mimutes": "minutes", "minuit": "minute", "miiinute": "minute",
  "togther": "together", "tigetherv": "together", "togeth": "together",
  "happpy": "happy", "veryhapppy": "very happy", "loveily": "lovely",
  "dellbght": "delightful", "trilled": "thrilled", "thrlled": "thrilled",
  "frisfrared": "frustrated", "relaxsd": "relaxed", "arrve": "arrive",
  "recieved": "received", "appreciats": "appreciates", "strorms": "storms",
  "eyses": "eyes", "eysewere": "eyes were", "glssses": "glasses", "glassssout": "glasses out",
  "hearin": "hearing", "scivens": "Scrivens", "rolatori": "rollator",
  "neiighboutrs": "neighbours", "eighours": "neighbours", "fiiend": "friends", "friiends": "friends",
  "somone": "someone", "cansomr": "can some", "asssist": "assist",
  "goddess": "God", "godbess": "God bless", "godhelllp": "God help", "nightnight": "night night",
  "dunt": "don't", "dont": "don't", "doesnt": "doesn't", "cant": "can't", "wont": "won't",
  "pl": "pleased", "pll": "pleased", "pleeses": "pleased", "wit": "with", "booth": "both", "booths": "both",
  "tg": "TG"
};

// Two-word phrase chains so Nana can build full sentences by tapping suggestions in sequence
const NANA_TRIGRAM_MAP = {
  "hi my": ["loves", "love", "darling"],
  "my love": ["I do hope", "how are you", "thanks so much"],
  "my loves": ["I do hope", "hope all is well", "have a good day"],
  "good morning": ["my loves", "my love", "I hope"],
  "i do": ["hope", "enjoy", "know"],
  "do hope": ["you are all well", "you enjoy your", "your journey"],
  "i hope": ["you", "all is well", "your day"],
  "hope you": ["had a good day", "enjoy your evening", "are all well"],
  "hope all": ["is well", "goes well", "is fine"],
  "all is": ["well", "well with you", "good here"],
  "i am": ["so pleased", "pleased to know", "sure"],
  "am pleased": ["to know", "to hear", "you are"],
  "pleased to": ["know", "hear", "see you"],
  "am so": ["pleased", "sorry", "happy"],
  "so pleased": ["to see", "to know", "all is well"],
  "so good": ["to see you", "to hear", "to be together"],
  "enjoy your": ["evening", "day", "holiday"],
  "have a": ["good day", "lovely evening", "good night"],
  "had a": ["good night", "lovely day", "lovely visit"],
  "love you": ["both", "all", "so much"],
  "you both": ["so much", "very much", "love Mum"],
  "lots of": ["love", "love as always", "love Mum and Nana"],
  "of love": ["to you all", "as always Mum", "Nana xxxxx"],
  "love to": ["you all", "both of you", "everyone"],
  "take care": ["of yourselves", "my loves", "on your journey"],
  "care of": ["yourselves", "yourself", "each other"],
  "god bless": ["you all", "you both", "my darling"],
  "bless you": ["all", "both", "my loves"],
  "night night": ["God bless", "all my loves", "Mum xxxxx"],
  "thank you": ["so much", "for all your help", "my love"],
  "thanks so": ["much", "very much", "much for"],
  "in the": ["garden", "afternoon", "morning"],
  "on the": ["way", "seafront", "phone"],
  "with me": ["today", "love Mum", "now"],
  "looking forward": ["to seeing you", "to our chat", "to it"]
};

// Single-word next-word predictions
const NANA_NEXT_WORD_MAP = {
  "hi": ["my love", "my loves", "darling"],
  "oh": ["my darling", "my love", "so pleased"],
  "my": ["love", "loves", "darling"],
  "i": ["do hope", "am pleased", "have had"],
  "do": ["hope", "enjoy", "know"],
  "hope": ["you", "all is well", "your journey"],
  "am": ["pleased", "so pleased", "sure"],
  "pleased": ["to know", "to see", "that"],
  "so": ["pleased", "good to see", "much"],
  "you": ["both", "all", "enjoy"],
  "both": ["so much", "of you", "love Mum"],
  "enjoy": ["your", "the", "it all"],
  "your": ["evening", "journey", "visit"],
  "have": ["a good day", "had a", "been"],
  "good": ["morning", "night", "to see you"],
  "morning": ["my loves", "my love", "everyone"],
  "sunny": ["day", "morning", "afternoon"],
  "lots": ["of love", "of", "love"],
  "of": ["love", "yourselves", "you both"],
  "love": ["you both", "to you all", "Mum"],
  "take": ["care", "good care", "care my loves"],
  "care": ["of yourselves", "my loves", "of yourself"],
  "god": ["bless you", "bless you all", "bless my darling"],
  "bless": ["you all", "you both", "Mum"],
  "night": ["night", "God bless", "Mum"],
  "safe": ["and sound", "journey", "home"],
  "happy": ["to be", "smiling faces", "with me"],
  "smiling": ["faces", "and happy", "today"],
  "hugs": ["and kisses", "to you all", "Nana"],
  "keep": ["fit and well", "well", "warm"],
  "fit": ["and well", "and happy", "today"],
  "catch": ["up on", "up", "you later"],
  "thanks": ["so much", "for your", "once again"],
  "thank": ["you so much", "goodness", "you"],
  "in": ["the garden", "good time", "my room"],
  "the": ["garden", "weather", "seafront"],
  "for": ["lunch", "supper", "all your help"],
  "with": ["me", "you all", "her"],
  "she": ["is with me", "is happy", "is well"],
  "gill": ["is here", "and Louis", "is well"],
  "looking": ["forward to", "so well", "good"],
  "all": ["is well", "my love", "the difference"],
  "mum": ["and Nana", "xxxx", "Nana"],
  "nana": ["xxxxxxx", "and Supanana", "God bless"]
};

// Core vocabulary sorted by frequency in Nana's messages for instant prefix & fuzzy matching
const NANA_VOCAB = [
  "love", "loves", "darling", "darlings", "hope", "hoping", "enjoy", "enjoyed", "enjoying",
  "good", "night", "morning", "afternoon", "evening", "day", "today", "tomorrow", "weekend",
  "lovely", "pleased", "delighted", "thrilled", "certain", "sure", "always", "usually",
  "both", "much", "with", "here", "know", "she", "family", "company", "visit", "visited",
  "visitors", "welcome", "wonderful", "super", "garden", "seafront", "beach", "sunshine",
  "sunny", "weather", "forecast", "shade", "warm", "peace", "serenity", "blossom", "tree",
  "outside", "walk", "walking", "sitting", "reading", "lunch", "supper", "breakfast",
  "drink", "quiche", "cheese", "onion", "salad", "fruit", "journey", "drive", "traffic",
  "roads", "car", "flight", "holiday", "home", "house", "bedroom", "bathroom", "room",
  "floor", "flooring", "freezer", "lobby", "seat", "bed", "sleep", "awake", "tired", "dozy",
  "muddled", "lazy", "busy", "occupied", "relaxed", "better", "well", "healthy", "happy",
  "smiling", "faces", "pleasure", "joy", "lucky", "bless", "thank", "thanks", "thankful",
  "thoughtful", "kindness", "appreciate", "helpful", "repaired", "fixed", "working",
  "project", "gift", "present", "photos", "news", "chat", "message", "call", "calling",
  "phone", "tablet", "glasses", "hearing", "sight", "eyes", "ears", "Scrivens", "hospital",
  "nurse", "doctor", "stockings", "shoes", "rollator", "wheelchair", "shul", "neighbours",
  "friends", "children", "wedding", "parents", "together", "minutes", "hours", "week",
  "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday", "sorry",
  "please", "understand", "remember", "thinking", "longing", "missing", "concerning",
  "worried", "carefree", "trouble", "difference", "annoying",
  "Mum", "Nana", "Supanana", "Ryan", "Megan", "Gill", "Louis", "Denise", "Darien",
  "Nicky", "John", "Phil", "Zara", "Marcus", "Nicola", "Jo", "Lois", "Simon",
  "Yolanda", "Helen", "Lynda", "Steve", "Mike", "Luma", "TG", "xxxxxxx"
];

const VALID_WORD_SET = new Set([
  ...NANA_VOCAB.map(w => w.toLowerCase()),
  "i", "a", "am", "an", "as", "at", "be", "by", "do", "go", "he", "hi", "if", "in", "is", "it",
  "me", "my", "no", "of", "oh", "on", "or", "so", "to", "up", "us", "we", "all", "and", "are",
  "but", "can", "did", "for", "get", "got", "had", "has", "her", "him", "his", "how", "its",
  "lot", "not", "now", "off", "old", "one", "our", "out", "own", "see", "she", "too", "try",
  "two", "use", "was", "way", "who", "why", "you", "able", "also", "back", "been", "best",
  "both", "busy", "came", "care", "come", "cope", "days", "dear", "does", "done", "down",
  "each", "easy", "else", "even", "ever", "feel", "felt", "find", "fine", "fit", "folks",
  "fond", "free", "from", "full", "gave", "give", "glad", "goes", "gone", "great", "have",
  "hear", "help", "here", "high", "hold", "into", "jobs", "join", "just", "keep", "kept",
  "kind", "knew", "know", "lady", "last", "late", "left", "less", "life", "like", "look",
  "lost", "made", "make", "many", "meet", "miss", "more", "most", "much", "must", "near",
  "need", "next", "nice", "note", "once", "only", "open", "over", "part", "past", "plan",
  "pray", "pure", "put", "quite", "read", "real", "rest", "room", "safe", "said", "same",
  "save", "seat", "seem", "seen", "send", "sent", "shut", "side", "sit", "slow", "some",
  "soon", "sort", "stay", "step", "stop", "such", "sure", "take", "talk", "tell", "than",
  "that", "them", "then", "they", "this", "time", "told", "took", "town", "tree", "true",
  "turn", "used", "very", "wait", "wake", "walk", "want", "warm", "week", "well", "went",
  "were", "what", "when", "will", "wind", "wise", "wish", "with", "woke", "work", "year", "your"
]);

// Pre-compute all valid prefixes that legitimately contain a double letter (e.g. "goo" in "good", "see", "wee", "all", "hap" -> "happ")
const VALID_DOUBLE_LETTER_PREFIXES = new Set();
const EXTRA_DOUBLE_LETTER_WORDS = [
  'hello', 'coffee', 'dinner', 'little', 'still', 'small', 'book', 'kiss', 'green', 'sweet', 'butter', 'letter',
  'emma', 'hannah', 'sally', 'harry', 'nana', 'sorry', 'happy', 'good', 'food', 'soon', 'sleep', 'keep', 'week',
  'feel', 'call', 'tell', 'well', 'will', 'all', 'off', 'too', 'see', 'been', 'need', 'look', 'took', 'room',
  'door', 'miss', 'pass', 'less', 'full', 'pull', 'fall', 'tall', 'wall', 'ball', 'hall', 'bell', 'sell', 'fell',
  'pill', 'hill', 'fill', 'bill', 'gill', 'jill', 'mill', 'till', 'doll', 'roll', 'cool', 'pool', 'tool', 'moon',
  'noon', 'wood', 'foot', 'boot', 'cook', 'glass', 'grass', 'class', 'dress', 'press', 'cross', 'stuff', 'staff',
  'offer', 'office', 'summer', 'supper', 'pepper', 'apple', 'bottle', 'kettle', 'middle', 'cuddle', 'puzzle',
  'sunny', 'funny', 'bunny', 'penny', 'jenny', 'danny', 'nanny', 'granny', 'mummy', 'daddy', 'teddy', 'bobby',
  'tommy', 'jimmy', 'sammy', 'billy', 'milly', 'tilly', 'lilly', 'molly', 'holly', 'polly', 'dolly', 'kelly',
  'nelly', 'peggy', 'maggie', 'lizzie', 'betty', 'kitty', 'matt', 'scott', 'ross', 'tess', 'jess', 'ann', 'anne',
  'lynn', 'finn', 'glenn'
];
[...VALID_WORD_SET, ...EXTRA_DOUBLE_LETTER_WORDS].forEach(word => {
  if (/([a-z])\1/.test(word)) {
    for (let i = 2; i <= word.length; i++) {
      VALID_DOUBLE_LETTER_PREFIXES.add(word.slice(0, i));
    }
  }
});

// Letters that NEVER double in any word Nana uses
const NEVER_DOUBLE_LETTERS = new Set(['a', 'h', 'i', 'j', 'k', 'q', 'u', 'v', 'w', 'y', 'z']);

// Determine if pressing `c` twice in a row at the end of `lastWord` is a legitimate English double letter or a tremor bounce
function shouldAllowDoubleLetter(lastWord, c, timeSinceLastTapMs) {
  if (Number(settings.keyGuardMs ?? 160) === 0) return true;
  if (c === 'x') return true; // Always allow "xxxx" kisses
  if (NEVER_DOUBLE_LETTERS.has(c)) return false; // Never allow vv, uu, yy, ww, hh, ii, aa, kk
  if (lastWord.length <= 1) return false; // NO English word starts with a double letter (blocks LL, mm, gg, ss, bb at word start)
  const doubleGuardMs = Math.max(180, Number(settings.keyGuardMs ?? 160));
  if (timeSinceLastTapMs < doubleGuardMs) {
    NanaCore.logUxFriction?.('guard_reject', 'double_letter_timing', { key: c, gapMs: Math.round(timeSinceLastTapMs), minGapMs: doubleGuardMs });
    return false;
  }
  // Block if the word already has a double letter immediately preceding (stops "lloovvee")
  if (lastWord.length >= 3 && lastWord.slice(-2, -1) === lastWord.slice(-3, -2)) return false;
  // Deliberate slow 2nd letter tap is allowed even if the word isn't in our small dictionary
  if (timeSinceLastTapMs >= Math.max(420, doubleGuardMs * 2.2)) return true;
  // Otherwise only allow if `lastWord + c` is an actual prefix of a valid double-letter word
  const candidatePrefix = (lastWord + c).toLowerCase();
  return VALID_DOUBLE_LETTER_PREFIXES.has(candidatePrefix);
}

// Strip accidental tremor double-bounces from a word (e.g. "lloovvee" -> "love", "bboothh" -> "both", "mmuumm" -> "mum")
function deStutterWord(rawWord) {
  const lower = (rawWord || "").toLowerCase().replace(/[^a-z]/g, "");
  if (lower.length < 2) return lower;
  if (/^x+$/.test(lower)) return lower;

  // 1. Collapse any alternating 2-letter tremor loops like "eesseesseesess" or "eseseses" -> "es"
  let collapsed = lower
    .replace(/([a-z])\1+/g, (match, ch, offset) => {
      // Keep legitimate double letters only if not at offset 0 and not in NEVER_DOUBLE_LETTERS
      if (offset === 0 || NEVER_DOUBLE_LETTERS.has(ch)) return ch;
      return ch + ch;
    })
    .replace(/([a-z]{2})\1{2,}/g, '$1');

  if (NANA_TYPO_MAP[collapsed]) return NANA_TYPO_MAP[collapsed];
  if (VALID_WORD_SET.has(collapsed)) return collapsed;

  // 2. Fully single-collapse all repeated letters ("lloovvee" -> "love", "bboothh" -> "both", "mmuumm" -> "mum")
  const single = lower.replace(/([a-z])\1+/g, '$1');
  if (NANA_TYPO_MAP[single]) return NANA_TYPO_MAP[single];
  if (VALID_WORD_SET.has(single)) return single;

  return single;
}

const PROPER_NOUN_CAPITALIZATION = Object.fromEntries(
  NANA_VOCAB.filter(w => /^[A-Z]/.test(w)).map(w => [w.toLowerCase(), w])
);
PROPER_NOUN_CAPITALIZATION["i"] = "I";

function restoreProperCasing(word) {
  return word.split(' ').map(part => {
    const clean = part.toLowerCase();
    return PROPER_NOUN_CAPITALIZATION[clean] || part;
  }).join(' ');
}

// Split 2 or 3 glued words when Nana misses the spacebar (e.g. "loveyouboth" -> "love you both", "gillishere" -> "Gill is here")
function trySplitRunTogetherWord(rawCleanWord) {
  const cleanWord = deStutterWord(rawCleanWord);
  if (cleanWord.length < 4 || VALID_WORD_SET.has(cleanWord)) return null;
  if (NANA_TYPO_MAP[cleanWord]) return NANA_TYPO_MAP[cleanWord];

  const isKnownToken = (s) => s.length >= 2 && (VALID_WORD_SET.has(s) || !!NANA_TYPO_MAP[s]);
  const resolveToken = (s) => restoreProperCasing(NANA_TYPO_MAP[s] || s);

  // Try 2-word split (e.g. "loveyou", "withme", "toknow", "somuch")
  for (let i = 2; i <= cleanWord.length - 2; i++) {
    const w1 = cleanWord.slice(0, i);
    const w2 = cleanWord.slice(i);
    if ((w1 === 'i' || w1 === 'l' || isKnownToken(w1)) && isKnownToken(w2)) {
      const p1 = (w1 === 'i' || w1 === 'l') ? 'I' : resolveToken(w1);
      return `${p1} ${resolveToken(w2)}`;
    }
  }

  // Try 3-word split (e.g. "loveyouboth", "gillishere", "sheishappy")
  if (cleanWord.length >= 7) {
    for (let i = 2; i <= cleanWord.length - 4; i++) {
      const w1 = cleanWord.slice(0, i);
      if (!(w1 === 'i' || w1 === 'l' || isKnownToken(w1))) continue;
      for (let j = i + 2; j <= cleanWord.length - 2; j++) {
        const w2 = cleanWord.slice(i, j);
        const w3 = cleanWord.slice(j);
        const w3Trim = (w3.endsWith('s') && ! isKnownToken(w3) && isKnownToken(w3.slice(0, -1))) ? w3.slice(0, -1) : w3;
        if (isKnownToken(w2) && isKnownToken(w3Trim)) {
          const p1 = (w1 === 'i' || w1 === 'l') ? 'I' : resolveToken(w1);
          return `${p1} ${resolveToken(w2)} ${resolveToken(w3Trim)}`;
        }
      }
    }
  }
  return null;
}

function getEmptyBoxContextStarters() {
  const hr = new Date().getHours();
  const timeGreeting = hr < 12 ? "Good morning my loves" : (hr >= 19 ? "Night night God bless" : "Hi my loves");

  const keys = Object.keys(state.bulletinSnap || {});
  if (keys.length) {
    const lastMsg = state.bulletinSnap[keys[keys.length - 1]];
    const isFromFamily = lastMsg && !lastMsg.fromNana && lastMsg.author?.toLowerCase() !== 'nana';
    if (isFromFamily) {
      const hasPhoto = !!(lastMsg.fileId || lastMsg.photoFileId || lastMsg.imageUrl || lastMsg.photoUrl || lastMsg.photo);
      if (hasPhoto) return ["Lovely photo", "Thanks for the photos", timeGreeting];
      if (/^[❤️💋😘☘️👍\s]+$/.test(lastMsg.text || '')) {
        return ["Lots of love", "Love you both", timeGreeting];
      }
    }
  }
  return [timeGreeting, "I do hope", "Love you both"];
}

// Compute Levenshtein edit distance for fuzzy matching (handles 1–2 letter slips)
function editDistance(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 99;
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = a[i - 1] === b[j - 1]
        ? dp[i - 1][j - 1]
        : 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
    }
  }
  return dp[a.length][b.length];
}

function getCurrentTypingContext(rawText) {
  const val = rawText || "";
  const endsWithSpace = val.endsWith(" ");
  const parts = val.trim().split(/\s+/).filter(Boolean);
  if (!val.length) return { currentWord: "", prevWord: "", prevTwoWords: "" };
  const clean = (s) => (s || "").toLowerCase().replace(/[^a-z]/g, "");
  if (endsWithSpace) {
    const p1 = clean(parts[parts.length - 1]);
    const p2 = clean(parts[parts.length - 2]);
    return { currentWord: "", prevWord: p1, prevTwoWords: p2 ? `${p2} ${p1}` : "" };
  }
  const p1 = clean(parts[parts.length - 2]);
  const p2 = clean(parts[parts.length - 3]);
  return {
    currentWord: parts[parts.length - 1] || "",
    prevWord: p1,
    prevTwoWords: p2 ? `${p2} ${p1}` : ""
  };
}

function computeSmartSuggestions(rawText) {
  const { currentWord, prevWord, prevTwoWords } = getCurrentTypingContext(rawText);
  const rawCleanCur = currentWord.toLowerCase().replace(/[^a-z]/g, "");
  const cleanCur = deStutterWord(rawCleanCur);

  // Case 1: Empty box or just finished a word -> check 2-word Trigram map, then 1-word Bigram map, then context starters
  if (!cleanCur) {
    const chain = (prevTwoWords && NANA_TRIGRAM_MAP[prevTwoWords])
      || (prevWord && NANA_NEXT_WORD_MAP[prevWord])
      || getEmptyBoxContextStarters();
    return chain.map(w => ({
      text: w,
      replaceCurrent: false,
      isAutoFix: false
    }));
  }

  const results = [];
  const seen = new Set();
  const addCandidate = (word, isAutoFix = false) => {
    const formatted = restoreProperCasing(word);
    const key = formatted.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      results.push({ text: formatted, replaceCurrent: true, isAutoFix });
    }
  };

  // 1. Direct match in Nana's personal typo map (using both raw & de-stuttered forms)
  if (NANA_TYPO_MAP[rawCleanCur]) addCandidate(NANA_TYPO_MAP[rawCleanCur], true);
  if (NANA_TYPO_MAP[cleanCur]) addCandidate(NANA_TYPO_MAP[cleanCur], true);

  // 2. Check if she missed the spacebar between 2 or 3 valid words (e.g. "loveyouboth" -> "love you both")
  const splitAttempt = trySplitRunTogetherWord(rawCleanCur);
  if (splitAttempt) {
    addCandidate(splitAttempt, true);
  }

  // 3. If de-stuttering produced a clean valid word (e.g. "lloovvee" -> "love"), offer it as #1 auto-fix
  if (cleanCur !== rawCleanCur && VALID_WORD_SET.has(cleanCur)) {
    addCandidate(cleanCur, true);
  }

  // 4. Prefix match in Nana's vocabulary
  for (const w of NANA_VOCAB) {
    if (w.toLowerCase().startsWith(cleanCur) && w.toLowerCase() !== rawCleanCur) {
      addCandidate(w, false);
      if (results.length >= 3) break;
    }
  }

  // 5. Fuzzy typo match (edit distance <= 2) for words >= 3 chars
  if (results.length < 3 && cleanCur.length >= 3) {
    const fuzzyMatches = [];
    for (const w of NANA_VOCAB) {
      const lw = w.toLowerCase();
      if (seen.has(lw)) continue;
      const distFull = editDistance(cleanCur, lw);
      const distPref = lw.length > cleanCur.length ? editDistance(cleanCur, lw.slice(0, cleanCur.length)) : 99;
      const bestDist = Math.min(distFull, distPref);
      if (bestDist <= (cleanCur.length >= 5 ? 2 : 1)) {
        fuzzyMatches.push({ w, d: bestDist });
      }
    }
    fuzzyMatches.sort((a, b) => a.d - b.d).forEach(m => {
      if (results.length < 3) addCandidate(m.w, true);
    });
  }

  // Fill any remaining slots with helpful defaults
  const fallbacks = ["love", "hope", "pleased", "good", "Mum"];
  for (const f of fallbacks) {
    if (results.length >= 3) break;
    addCandidate(f, false);
  }

  return results.slice(0, 3);
}

// If Nana mistyped a word fragment ("cerai" or "mmuu") and then re-typed the word ("certain" or "Mum"), collapse the fragment
function collapseRestartedWordFragment(text) {
  const parts = text.trimEnd().split(/\s+/);
  if (parts.length < 2) return text;
  const last = parts[parts.length - 1];
  const prev = parts[parts.length - 2];
  const cleanLast = deStutterWord(last);
  const cleanPrev = deStutterWord(prev);
  if (cleanLast.length >= 3 && cleanPrev.length >= 2 && cleanPrev.length <= cleanLast.length) {
    if (cleanLast === cleanPrev || (cleanLast.slice(0, 2) === cleanPrev.slice(0, 2) && (!VALID_WORD_SET.has(cleanPrev) || cleanLast.startsWith(cleanPrev)))) {
      parts.splice(parts.length - 2, 1);
      return parts.join(' ') + (text.endsWith(' ') ? ' ' : '');
    }
  }
  return text;
}

function renderWordSuggestionsBar() {
  const bar = $('nana-word-suggestions');
  if (!bar) return;
  const input = $('nana-chat-input');
  const suggestions = computeSmartSuggestions(input?.value || "");
  bar.innerHTML = '';

  suggestions.forEach(sug => {
    const btn = document.createElement('button');
    btn.className = 'nana-predict-btn' + (sug.isAutoFix ? ' autocorrect-match' : '');
    btn.textContent = sug.isAutoFix ? `✨ ${sug.text}` : sug.text;
    btn.onpointerdown = (ev) => {
      if (ev) {
        if (ev.isPrimary === false) return;
        if (ev.pointerType === 'mouse' && ev.button !== 0) return;
        ev.preventDefault();
        ev.stopPropagation();
      }
      state.lastTapHandledMs = Date.now();
      applySuggestedWord(sug);
    };
    bar.appendChild(btn);
  });
}

function applySuggestedWord(sug) {
  const input = $('nana-chat-input');
  if (!input) return;
  let cur = input.value || "";

  if (sug.replaceCurrent) {
    cur = cur.replace(/\S+$/, '') + sug.text + ' ';
  } else {
    if (cur.length && !cur.endsWith(' ')) cur += ' ';
    cur += sug.text + ' ';
  }

  cur = collapseRestartedWordFragment(cur);
  cur = cur.charAt(0).toUpperCase() + cur.slice(1);
  input.value = cur;
  lastKeyTapMs = Date.now();
  resetKeyboardAutoHideTimer();
  window.wakeScreenAndResetDimTimer?.();
  syncChatInputDisplay();
}

window.deleteLastSeniorWord = (ev) => {
  if (ev) {
    if (ev.isPrimary === false) return;
    if (ev.pointerType === 'mouse' && ev.button !== 0) return;
    ev.preventDefault();
    ev.stopPropagation();
  }
  const now = Date.now();
  if (now - lastKeyTapMs < 160) {
    NanaCore.logUxFriction?.('guard_reject', 'word_delete_cooldown', { gapMs: now - lastKeyTapMs, minGapMs: 160 });
    return;
  }
  lastKeyTapMs = now;
  const input = $('nana-chat-input');
  if (!input) return;
  if ((input.value || '').trim()) {
    NanaCore.logUxFriction?.('kb_backspace', 'deleted_word', { charsLeft: (input.value || '').trim().length });
  }
  input.value = (input.value || '').trimEnd().replace(/\S+$/, '');
  resetKeyboardAutoHideTimer();
  window.wakeScreenAndResetDimTimer?.();
  syncChatInputDisplay();
};

// --- 1. UNREAD CHECK & PHOTO URL RESOLUTION ---
export function isMessageUnreadByNana(item) {
  if (!item) return false;
  if (item.systemAlert) return false;
  const isOut = !!item.fromNana || item.author?.toLowerCase() === 'nana';
  if (isOut) return false;
  const clearedAt = Number(settings.bulletinClearedAt) || 0;
  return !(item.readByNanaAt || (Number(item.timestamp) || 0) <= clearedAt);
}
NanaCore.isMessageUnreadByNana = isMessageUnreadByNana;

function isPrivateBulletinItem(item) {
  if (!item || typeof item !== 'object') return false;
  if (item.isPrivate || item.private || item.directToNana || item.isDirect || item.dm) return true;
  const scope = String(item.scope || item.chatType || item.telegramChatType || item.visibility || '').trim().toLowerCase();
  return scope === 'private' || scope === 'dm' || scope === 'direct';
}

function canCurrentUserSeeBulletinItem(item) {
  if (!item || typeof item !== 'object') return false;
  if (role === 'nana') return !item.systemAlert;
  if (!isPrivateBulletinItem(item)) return true;

  const me = NanaCore.activeFamilyMember || activeFamilyMember;
  const myId = String(me?.id || '').trim().toLowerCase();
  const myName = String(me?.name || '').trim().toLowerCase();
  const mySpoken = String(me?.spokenName || '').trim().toLowerCase();

  if (Array.isArray(item.allowedMemberIds) && item.allowedMemberIds.some(id => String(id).trim().toLowerCase() === myId)) return true;
  if (Array.isArray(item.visibleTo) && item.visibleTo.some(id => String(id).trim().toLowerCase() === myId)) return true;

  const senderId = String(item.senderId || item.memberId || item.authorId || item.fromMemberId || '').trim().toLowerCase();
  if (senderId) return senderId === myId;

  const author = String(item.author || '').trim().toLowerCase();
  if (author && (author === myName || author === mySpoken || author === myId)) return true;

  return false;
}

function canNanaReadScreenNow() {
  if (role !== 'nana') return false;
  if (document.visibilityState === 'hidden') return false;
  if (document.body.classList.contains('screen-dimmed')) return false;
  if (state.isPhotoScreensaverActive) return false;
  if ($('night-dimmer')?.style.display === 'flex') return false;
  const modal = $('bulletin-modal');
  if (!modal || modal.style.display !== 'flex' || modal.classList.contains('kb-fullscreen')) return false;
  if ($('chat-photo-browser-overlay')?.style.display === 'flex') return false;
  if (state.currentState && state.currentState !== 'idle') return false;
  const idleMs = Date.now() - (Number(state.lastActivityOrCallMs) || 0);
  if (idleMs > 90000) return false;
  return true;
}

const photoDataUrlCache = new Map();
function setBoundedBlobCache(cacheMap, key, val, maxEntries) {
  if (cacheMap.has(key)) {
    const old = cacheMap.get(key);
    if (old && old !== val && String(old).startsWith('blob:')) {
      try { URL.revokeObjectURL(old); } catch (_) {}
    }
    cacheMap.delete(key);
  }
  cacheMap.set(key, val);
  while (cacheMap.size > maxEntries) {
    const oldestKey = cacheMap.keys().next().value;
    const oldestVal = cacheMap.get(oldestKey);
    cacheMap.delete(oldestKey);
    if (oldestVal && String(oldestVal).startsWith('blob:')) {
      try { URL.revokeObjectURL(oldestVal); } catch (_) {}
    }
  }
}

async function loadLegacyPhotoIntoImg(fileId, imgEl) {
  if (!fileId || !imgEl || !CONFIG?.googleScriptUrl || !SERVICE_TOKEN) return;
  try {
    let url = photoDataUrlCache.get(fileId);
    if (!url) {
      const proxyUrl = `${CONFIG.googleScriptUrl}?action=get_photo&fileId=${encodeURIComponent(fileId)}&secret=${encodeURIComponent(SERVICE_TOKEN)}`;
      const res = await fetch(proxyUrl);
      if (!res.ok) return;
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      if (ct.includes('application/json')) {
        const data = await res.json();
        url = data?.dataUrl || (data?.base64 ? `data:${data.mimeType || 'image/jpeg'};base64,${data.base64}` : null);
      } else {
        const blob = await res.blob();
        url = URL.createObjectURL(blob);
      }
      if (url) setBoundedBlobCache(photoDataUrlCache, fileId, url, 15);
    }
    if (url && imgEl.isConnected) imgEl.src = url;
  } catch (_) {}
}

function resolveChatPhotoUrl(item) {
  if (!item) return null;
  const raw = String(item.imageUrl || item.photoUrl || item.image || item.photo || item.mediaUrl || '').trim();
  if (raw) {
    if (/^(data:image\/|https?:\/\/|blob:)/i.test(raw)) return raw;
    if (/^[A-Za-z0-9+/=]{100,}$/.test(raw)) return `data:image/jpeg;base64,${raw}`;
    return raw;
  }
  return null;
}

// --- 2. VIEWPORT READ RECEIPTS & TICKER VISIBILITY ---
function repositionUnreadDividerLive(feedEl = $('bulletin-posts-container')) {
  if (!feedEl) return;
  const firstUnread = feedEl.querySelector('.tg-bubble.unread-msg');
  let div = $('first-unread-divider');
  if (!firstUnread) {
    div?.remove();
    return;
  }
  if (!div) {
    div = document.createElement('div');
    div.id = 'first-unread-divider';
    div.className = 'tg-unread-divider';
    div.textContent = '⬇️ NEW UNREAD MESSAGES BELOW ⬇️';
  }
  if (div.nextElementSibling !== firstUnread) {
    const prevTop = div.parentElement === feedEl ? div.offsetTop : -1;
    const prevH = div.parentElement === feedEl ? div.offsetHeight : 0;
    feedEl.insertBefore(div, firstUnread);
    if (prevTop >= 0 && prevTop < feedEl.scrollTop && prevH > 0) {
      feedEl.scrollTop = Math.max(0, feedEl.scrollTop - prevH);
    }
  }
}

async function markSingleMessageReadByNana(msgKey, bubbleEl) {
  if (!canNanaReadScreenNow() || !msgKey || pendingReadMarks.has(msgKey)) return;
  const item = state.bulletinSnap[msgKey];
  if (!item || !isMessageUnreadByNana(item)) return;
  pendingReadMarks.add(msgKey);
  const prevReadAt = item.readByNanaAt;
  const now = Date.now();
  item.readByNanaAt = now;

  if (bubbleEl) {
    bubbleEl.classList.remove('unread-msg');
    bubbleEl.querySelector('.tg-new-tag')?.remove();
  }
  repositionUnreadDividerLive();
  updateBulletinTickerVisibility();

  try {
    await update(ref(db, `${basePath}/bulletin/${msgKey}`), { readByNanaAt: now });
  } catch (_) {
    if (prevReadAt === undefined) delete item.readByNanaAt;
    else item.readByNanaAt = prevReadAt;
    updateBulletinTickerVisibility();
  } finally {
    pendingReadMarks.delete(msgKey);
  }
}

function setupNanaChatReadObserver() {
  if (role !== 'nana') return;
  if (chatIntersectionObserver) chatIntersectionObserver.disconnect();
  const feed = $('bulletin-posts-container');
  if (!feed || !canNanaReadScreenNow()) return;

  chatIntersectionObserver = new IntersectionObserver((entries) => {
    if (!canNanaReadScreenNow()) return;
    entries.forEach(entry => {
      if (entry.isIntersecting && entry.intersectionRatio >= 0.55) {
        const key = entry.target.dataset.msgKey;
        if (key) markSingleMessageReadByNana(key, entry.target);
      }
    });
  }, { root: feed, threshold: [0.55, 0.85] });

  feed.querySelectorAll('.tg-bubble[data-msg-key]').forEach(el => {
    const key = el.dataset.msgKey;
    const msg = key ? state.bulletinSnap[key] : null;
    if (key && msg && !isVoiceMessageItem(msg) && isMessageUnreadByNana(msg)) {
      chatIntersectionObserver.observe(el);
    }
  });
}

$('bulletin-modal')?.addEventListener('pointerdown', () => {
  if (role !== 'nana') return;
  setTimeout(() => {
    if (canNanaReadScreenNow()) {
      setupNanaChatReadObserver();
      window.handleChatScroll($('bulletin-posts-container'));
    }
  }, 120);
}, { passive: true });

export function updateBulletinTickerVisibility() {
  const bar = $('message-ticker-bar');
  const unreadCount = Object.values(state.bulletinSnap).filter(p => canCurrentUserSeeBulletinItem(p) && isMessageUnreadByNana(p)).length;
  const hasUnread = unreadCount > 0;
  if (bar) bar.style.display = (settings.showBulletinBar !== false && hasUnread) ? 'flex' : 'none';
  document.querySelectorAll('.chat-unread-badge').forEach(badge => {
    badge.innerText = unreadCount > 9 ? '9+' : `${unreadCount} NEW`;
    badge.style.display = hasUnread ? 'inline-block' : 'none';
  });
  updateStickyUnreadBar();
}
hooks.updateBulletinTicker = updateBulletinTickerVisibility;

window.dismissCurrentBulletinBar = async (force = false) => {
  if (role !== 'nana' && !force) return;
  const now = Date.now();
  settings.bulletinClearedAt = now;
  const updates = { [`${basePath}/settings/bulletinClearedAt`]: now };
  Object.entries(state.bulletinSnap).forEach(([k, item]) => {
    if (isMessageUnreadByNana(item)) {
      item.readByNanaAt = now;
      updates[`${basePath}/bulletin/${k}/readByNanaAt`] = now;
    }
  });
  updateBulletinTickerVisibility();
  $('first-unread-divider')?.remove();
  document.querySelectorAll('.tg-bubble.unread-msg').forEach(b => b.classList.remove('unread-msg'));
  document.querySelectorAll('.tg-new-tag').forEach(t => t.remove());
  await update(ref(db), updates);
};

// --- 3. SENIOR ONSCREEN KEYBOARD & INPUT COMPOSER ---
function syncChatInputDisplay() {
  const input = $('nana-chat-input'), typed = $('nana-chat-typed'), ph = $('nana-chat-placeholder'), box = $('nana-chat-display');
  if (!input || !typed || !ph) return;
  const val = input.value || "", kbOpen = $('bulletin-modal')?.classList.contains('kb-fullscreen');
  if (role === 'nana' && settings.voiceMessagingEnabled !== false) {
    const mode = settings.nanaMessageEntryMode || 'choice';
    ph.textContent = mode === 'voice'
      ? '🎙️ Tap here to speak a voice message...'
      : (mode === 'keyboard' ? 'Tap here to open big keyboard...' : '💬 Tap here to speak or type a message...');
  } else {
    ph.textContent = 'Tap here to open big keyboard...';
  }
  ph.style.display = (!val.length && !kbOpen) ? 'inline' : 'none';
  typed.textContent = val.replace(/ /g, '\u00A0');
  if (box) box.scrollLeft = box.scrollWidth;
  document.querySelectorAll('#bulletin-modal .tg-send-btn').forEach(btn => {
    btn.disabled = !val.trim().length;
  });
  scheduleWordSuggestionsRender();
}

let wordSuggestRaf = null;
function scheduleWordSuggestionsRender() {
  if (wordSuggestRaf) return;
  wordSuggestRaf = requestAnimationFrame(() => {
    wordSuggestRaf = null;
    renderWordSuggestionsBar();
  });
}

export function renderSeniorKeyboardLayout() {
  const container = $('senior-kb-letters-container');
  if (!container) return;
  const layout = settings.keyboardLayout || 'qwerty';
  lastRenderedKbLayout = layout;
  const rows = layout === 'abcdef'
    ? [['A','B','C','D','E','F','G','H','I','J'], ['K','L','M','N','O','P','Q','R','S','T'], ['U','V','W','X','Y','Z']]
    : [['Q','W','E','R','T','Y','U','I','O','P'], ['A','S','D','F','G','H','J','K','L'], ['Z','X','C','V','B','N','M']];
  container.innerHTML = '';

  const buildRow = (letters, cols, extra = '') => {
    const r = document.createElement('div');
    r.className = 'kb-row-grid';
    r.style.cssText = `display:grid;grid-template-columns:repeat(${cols},1fr);gap:0;${extra}`;
    letters.forEach(l => {
      const b = document.createElement('button');
      b.className = 'kb-letter-btn';
      b.textContent = l;
      b.onpointerdown = (ev) => window.typeSeniorKey(l, ev);
      r.appendChild(b);
    });
    return r;
  };

  container.appendChild(buildRow(rows[0], 10));
  container.appendChild(buildRow(rows[1], layout === 'abcdef' ? 10 : 9));
  const r3 = buildRow(rows[2], 9);
  const del = document.createElement('button');
  del.className = 'kb-letter-btn';
  del.style.cssText = `--kb-cap-bg:#7f1d1d;--kb-cap-border:#f87171;color:#fff;grid-column:span ${layout === 'abcdef' ? 3 : 2};`;
  del.textContent = '⌫ Delete';
  del.onpointerdown = (ev) => window.typeSeniorKey('BACKSPACE', ev);
  r3.appendChild(del);
  container.appendChild(r3);
  renderWordSuggestionsBar();
}

function resetKeyboardAutoHideTimer() {
  clearTimeout(keyboardHideTimer);
  const sec = Number(settings.keyboardTimeoutSec ?? 60);
  if (sec > 0) {
    keyboardHideTimer = setTimeout(() => {
      if ($('bulletin-modal')?.classList.contains('kb-fullscreen')) {
        const charsTyped = ($('nana-chat-input')?.value || '').trim().length;
        NanaCore.logUxFriction?.('kb_timeout', `Keyboard timed out after ${sec}s`, { charsTyped });
      }
      window.closeSeniorKeyboard(true);
      syncChatInputDisplay();
    }, sec * 1000);
  }
}

function scrollToFirstUnreadOrBottom() {
  const feed = $('bulletin-posts-container'), div = $('first-unread-divider');
  if (!feed) return;
  if (div) div.scrollIntoView({ behavior: 'auto', block: 'start' });
  else {
    const firstUnread = feed.querySelector('.tg-bubble.unread-msg');
    if (firstUnread) firstUnread.scrollIntoView({ behavior: 'auto', block: 'start' });
    else feed.scrollTop = feed.scrollHeight;
  }
  setTimeout(() => {
    setupNanaChatReadObserver();
    window.handleChatScroll(feed);
  }, 150);
}

window.openFamilyBulletin = () => {
  if (role === 'family' && !NanaCore.hasPortalFeature?.('chat')) return alert("Family Chat is not enabled for your account.");
  savedChatScrollTop = null;
  const m = $('bulletin-modal');
  m.classList.remove('kb-fullscreen');
  m.style.display = 'flex';
  if ($('senior-onscreen-keyboard')) $('senior-onscreen-keyboard').style.display = 'none';
  renderBulletinFeed(true);
  syncChatInputDisplay();
  refreshBulletinPhotoHistoryIfNeeded(false);
  window.wakeScreenAndResetDimTimer?.();
  NanaCore.recordTouchActivity?.("Opened Family Chat");
  hooks.broadcastScreen?.();
};

window.closeFamilyBulletin = () => {
  if (chatIntersectionObserver) chatIntersectionObserver.disconnect();
  pauseActiveChatVoiceMessage?.();
  cancelNanaVoiceRecording?.(true);
  window.closeChatVideoOverlay?.();
  window.closeChatPhotoBrowser?.();
  window.closeReplyChooser?.();
  $('bulletin-modal').style.display = 'none';
  window.closeSeniorKeyboard(false);
  window.speechSynthesis?.cancel();
  window.wakeScreenAndResetDimTimer?.();
  NanaCore.recordTouchActivity?.("On Home Grid");
  hooks.broadcastScreen?.();
};

window.openActualSeniorKeyboard = () => {
  if (role !== 'nana') return;
  window.closeReplyChooser?.();
  const modal = $('bulletin-modal');
  const input = $('nana-chat-input');
  if (modal?.classList.contains('kb-fullscreen') && input?.value?.trim()) {
    window.speakNote?.(input.value.trim());
    return;
  }
  const feed = $('bulletin-posts-container');
  if (feed && !modal?.classList.contains('kb-fullscreen')) {
    savedChatScrollTop = feed.scrollTop;
  }
  if (chatIntersectionObserver) chatIntersectionObserver.disconnect();
  renderSeniorKeyboardLayout();
  modal?.classList.add('kb-fullscreen');
  if ($('senior-onscreen-keyboard')) $('senior-onscreen-keyboard').style.display = 'flex';
  syncChatInputDisplay();
  resetKeyboardAutoHideTimer();
  window.wakeScreenAndResetDimTimer?.();
  hooks.broadcastScreen?.();
};

window.openSeniorKeyboard = () => {
  if (role !== 'nana') return;
  const modal = $('bulletin-modal');
  const input = $('nana-chat-input');
  if (modal?.classList.contains('kb-fullscreen')) {
    if (input?.value?.trim()) window.speakNote?.(input.value.trim());
    return;
  }
  if (role === 'nana' && settings.voiceMessagingEnabled !== false && !(input?.value || '').trim()) {
    const entryMode = settings.nanaMessageEntryMode || 'choice';
    if (entryMode === 'voice') {
      window.startNanaVoiceRecording?.();
      return;
    }
    if (entryMode === 'choice') {
      window.openReplyChooser?.();
      return;
    }
  }
  window.openActualSeniorKeyboard();
};

let chatKbClosedAtMs = 0;
let chatBleedGuardTimer = null;
function applyChatBleedThroughGuard(ms = 750) {
  if (role !== 'nana') return;
  chatKbClosedAtMs = Date.now();
  const targets = [
    $('chat-photos-bar'),
    document.querySelector('#bulletin-modal .tg-header'),
    document.querySelector('#bulletin-modal .nana-nav-pills')
  ].filter(Boolean);
  targets.forEach(el => el.classList.add('chat-bleed-guard'));
  clearTimeout(chatBleedGuardTimer);
  chatBleedGuardTimer = setTimeout(() => {
    targets.forEach(el => el.classList.remove('chat-bleed-guard'));
  }, ms);
}

window.closeSeniorKeyboard = (restoreScroll = true) => {
  clearTimeout(keyboardHideTimer);
  window.closeReplyChooser?.();
  const modal = $('bulletin-modal');
  const wasFullscreen = modal?.classList.contains('kb-fullscreen');
  if (wasFullscreen) applyChatBleedThroughGuard(750);
  if ($('senior-onscreen-keyboard')) $('senior-onscreen-keyboard').style.display = 'none';
  modal?.classList.remove('kb-fullscreen');
  syncChatInputDisplay();
  if (modal?.style.display === 'flex' && (wasFullscreen || !restoreScroll)) {
    if (!restoreScroll) savedChatScrollTop = null;
    setTimeout(() => {
      const feed = $('bulletin-posts-container');
      if (feed) {
        if (restoreScroll && savedChatScrollTop !== null) feed.scrollTop = savedChatScrollTop;
        else if (!restoreScroll) feed.scrollTop = feed.scrollHeight;
        setupNanaChatReadObserver();
        scheduleNanaScrollPhotoUpdate(feed);
      }
    }, 30);
  }
  hooks.broadcastScreen?.();
};

let chatPhotoScaleRaf = null;
function updateNanaScrollPhotoSizes(feedEl = $('bulletin-posts-container')) {
  if (role !== 'nana' || !feedEl || $('bulletin-modal')?.classList.contains('kb-fullscreen')) return;
  const stages = feedEl.querySelectorAll('.tg-photo-stage');
  if (!stages.length) return;
  const feedRect = feedEl.getBoundingClientRect();
  if (!feedRect.height) return;
  const feedCenterY = feedRect.top + feedRect.height * 0.48;
  const maxDist = Math.max(180, feedRect.height * 0.58);

  stages.forEach(stage => {
    const img = stage.querySelector('.tg-chat-photo.nana-scroll-photo');
    if (!img) return;
    const r = stage.getBoundingClientRect();
    const photoCenterY = r.top + r.height / 2;
    const dist = Math.abs(photoCenterY - feedCenterY);
    const p = Math.max(0, Math.min(1, 1 - dist / maxDist));
    const eased = p * p * (3 - 2 * p);
    const scale = 0.66 + eased * 0.34;
    const opacity = 0.82 + eased * 0.18;
    img.style.setProperty('--photo-scale', scale.toFixed(3));
    img.style.setProperty('--photo-opacity', opacity.toFixed(3));
    img.classList.toggle('is-photo-focused', eased >= 0.7);
  });
}

function scheduleNanaScrollPhotoUpdate(feedEl = $('bulletin-posts-container')) {
  if (role !== 'nana' || chatPhotoScaleRaf) return;
  chatPhotoScaleRaf = requestAnimationFrame(() => {
    chatPhotoScaleRaf = null;
    updateNanaScrollPhotoSizes(feedEl);
  });
}

function updateStickyUnreadBar(feedEl = $('bulletin-posts-container')) {
  const bar = $('chat-sticky-unread-bar');
  const modal = $('bulletin-modal');
  if (!bar) return;
  if (!feedEl || !modal || modal.style.display !== 'flex' || modal.classList.contains('kb-fullscreen')) {
    bar.style.display = 'none';
    return;
  }
  const unreadCount = Object.values(state.bulletinSnap || {}).filter(p => canCurrentUserSeeBulletinItem(p) && isMessageUnreadByNana(p)).length;
  const unreadEls = Array.from(feedEl.querySelectorAll('.tg-bubble.unread-msg'));
  if (!unreadCount || !unreadEls.length) {
    bar.style.display = 'none';
    return;
  }
  const feedRect = feedEl.getBoundingClientRect();
  if (!feedRect || feedRect.height <= 0) {
    bar.style.display = 'none';
    return;
  }
  // Show sticky bar whenever ANY unread message (even after an older unheard voice note) is below the visible viewport
  const firstBelow = unreadEls.find(el => el.getBoundingClientRect().top > (feedRect.bottom - 12));
  if (firstBelow) {
    bar.textContent = `⬇️ ${unreadCount} NEW UNREAD ${unreadCount === 1 ? 'MESSAGE' : 'MESSAGES'} BELOW — Tap to jump down ⬇️`;
    bar.style.display = 'block';
  } else {
    bar.style.display = 'none';
  }
}

window.jumpToUnreadMessages = () => {
  const feed = $('bulletin-posts-container');
  if (!feed) return;
  const feedRect = feed.getBoundingClientRect();
  const unreadEls = Array.from(feed.querySelectorAll('.tg-bubble.unread-msg'));
  const target = unreadEls.find(el => el.getBoundingClientRect().top > (feedRect.bottom - 12)) || $('first-unread-divider') || unreadEls[0];
  if (target) {
    target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } else {
    feed.scrollTo({ top: feed.scrollHeight, behavior: 'smooth' });
  }
  window.wakeScreenAndResetDimTimer?.();
  setTimeout(() => {
    setupNanaChatReadObserver();
    window.handleChatScroll(feed);
    updateStickyUnreadBar(feed);
  }, 350);
};

const stickyUnreadBtn = $('chat-sticky-unread-bar');
if (stickyUnreadBtn) {
  stickyUnreadBtn.onclick = null;
  stickyUnreadBtn.removeAttribute('onclick');
  NanaCore.bindFeatherTap(stickyUnreadBtn, () => window.jumpToUnreadMessages(), { instant: true });
}

window.handleChatScroll = (el) => {
  if (role === 'nana' && el && !$('bulletin-modal')?.classList.contains('kb-fullscreen')) {
    savedChatScrollTop = el.scrollTop;
    scheduleNanaScrollPhotoUpdate(el);
    if (canNanaReadScreenNow()) {
      const feedRect = el.getBoundingClientRect();
      el.querySelectorAll('.tg-bubble.unread-msg[data-msg-key]').forEach(bubble => {
        const key = bubble.dataset.msgKey;
        const msg = key ? state.bulletinSnap[key] : null;
        if (!msg) return;
        if (isVoiceMessageItem(msg) && settings.voiceMessagingEnabled !== false) return;
        const r = bubble.getBoundingClientRect();
        const visibleHeight = Math.min(r.bottom, feedRect.bottom) - Math.max(r.top, feedRect.top);
        if (visibleHeight >= Math.min(r.height * 0.55, feedRect.height * 0.5)) {
          markSingleMessageReadByNana(key, bubble);
        }
      });
    }
  }
  updateStickyUnreadBar(el);
};

// Auto-correct the last completed word (de-stuttering tremor doubles & splitting run-togethers) when Nana presses Space or Send
function autoCorrectLastWordInString(str, capitalizeFirst = true) {
  const match = str.match(/^(.*?)([A-Za-z]+)([^A-Za-z]*)$/);
  if (!match) return str;
  const prefix = match[1];
  const word = match[2];
  const suffix = match[3] || '';
  const lower = word.toLowerCase();
  const destuttered = deStutterWord(lower);
  let fixedWord = word;

  if (lower === 'an' && /(?:^|\s)[iIl]\s+$/.test(prefix)) {
    fixedWord = 'am';
  } else if (NANA_TYPO_MAP[lower]) {
    fixedWord = NANA_TYPO_MAP[lower];
  } else if (NANA_TYPO_MAP[destuttered]) {
    fixedWord = NANA_TYPO_MAP[destuttered];
  } else {
    const split = trySplitRunTogetherWord(lower);
    if (split) {
      fixedWord = split;
    } else if (VALID_WORD_SET.has(destuttered)) {
      fixedWord = restoreProperCasing(destuttered);
    }
  }
  const fixedPrefix = lower === 'an' && /(?:^|\s)[iIl]\s+$/.test(prefix)
    ? prefix.replace(/([iIl])(\s+)$/, 'I$2')
    : prefix;
  const collapsed = collapseRestartedWordFragment(fixedPrefix + fixedWord + suffix);
  return (capitalizeFirst && collapsed.length)
    ? (collapsed.charAt(0).toUpperCase() + collapsed.slice(1))
    : collapsed;
}

window.typeSeniorKey = (char, ev) => {
  if (ev) {
    if (ev.isPrimary === false) return;
    if (ev.pointerType === 'mouse' && ev.button !== 0) return;
    ev.preventDefault();
    ev.stopPropagation();
  }

  const now = Date.now();
  const isEmoji = ['💋','❤️','☘️','👍','😘'].includes(char);
  const cfgGuard = Math.max(0, Number(settings.keyGuardMs ?? 160));
  const sameKey = (char === lastKeyChar);
  const timeSinceLastTap = now - lastKeyTapMs;

  // 1. Emoji Knuckle Guard: Ignore accidental emoji brushes within 260ms of typing a letter
  if (isEmoji && (now - lastLetterTapMs < 260)) {
    NanaCore.logUxFriction?.('guard_reject', 'emoji_knuckle_guard', { key: char, gapMs: now - lastLetterTapMs, minGapMs: 260 });
    return;
  }

  // 2. Separate same-key bounce protection from different-key presses (default 160ms same / 60ms diff)
  const sameKeyGap = cfgGuard > 0 ? Math.max(120, cfgGuard) : 70;
  const minGap = char === 'BACKSPACE'
    ? (sameKey ? 110 : 50)
    : char === ' '
      ? (sameKey ? 140 : 60)
      : (sameKey ? sameKeyGap : 60);
  if (timeSinceLastTap < minGap) {
    NanaCore.logUxFriction?.('guard_reject', 'key_cooldown', { key: char, gapMs: timeSinceLastTap, minGapMs: minGap });
    return;
  }

  const input = $('nana-chat-input');
  if (!input) return;
  let cur = input.value || "";

  if (char === ' ') {
    if (!cur.length || cur.endsWith(' ')) return;
    cur = autoCorrectLastWordInString(cur, true) + ' ';
    state.lastTapHandledMs = Date.now();
    lastKeyTapMs = now;
    lastKeyChar = char;
    if (ev?.currentTarget) {
      const b = ev.currentTarget;
      b.classList.add('kb-flash');
      setTimeout(() => b.classList.remove('kb-flash'), 120);
    }
    try { navigator.vibrate?.(12); } catch (_) {}
    input.value = cur;
    resetKeyboardAutoHideTimer();
    window.wakeScreenAndResetDimTimer?.();
    syncChatInputDisplay();
    return;
  }

  if (char !== 'BACKSPACE' && !isEmoji && char.length === 1 && /[A-Za-z]/.test(char)) {
    const c = char.toLowerCase();
    const lastWord = (cur.split(/\s+/).pop() || "").toLowerCase();
    const keyGuardEnabled = Number(settings.keyGuardMs ?? 160) > 0;

    // 3. Smart Double-Letter Tremor Filter (Stops "Llooveeyooubboothhs" & "mm uumm")
    if (keyGuardEnabled && lastWord.length >= 1 && lastWord.slice(-1) === c) {
      if (!shouldAllowDoubleLetter(lastWord, c, timeSinceLastTap)) {
        return;
      }
    }

    // 4. Never allow 3 identical letters in a row (except 'x' for kisses)
    if (c !== 'x' && lastWord.length >= 2 && lastWord.slice(-1) === c && lastWord.slice(-2, -1) === c) {
      return;
    }

    // 5. Alternating 2-Key Tremor Bounce Guard (Stops rapid "eesseesseesess" / "eseseses" while allowing Nana/Mama/Papa/banana and deliberate typing)
    if (keyGuardEnabled && lastWord.length >= 3) {
      const a = lastWord.slice(-3, -2), b = lastWord.slice(-2, -1), d = lastWord.slice(-1);
      const nextWord = lastWord + c;
      const isAllowedName = /(nana|mama|papa|banana)$/.test(nextWord);
      const prevThreeMs = recentLetterTimes.length >= 3 ? (now - recentLetterTimes[recentLetterTimes.length - 3]) : 9999;
      if (!isAllowedName && a === d && a !== b && c === b && prevThreeMs < 1400) {
        return; // Blocks 4th character of a rapid A-B-A-B tremor rock!
      }
    }

    // 6. Consonant-mash guard: if the current word already has 4 consonants in a row (not 'x'), ignore further consonant mashing
    if (keyGuardEnabled && c !== 'x' && !/[aeiouy]/.test(c) && /[bcdfghjklmnpqrstvwz]{4}$/.test(lastWord)) {
      return;
    }

    lastLetterTapMs = now;
    recentLetterTimes.push(now);
    if (recentLetterTimes.length > 4) recentLetterTimes.shift();
  }

  state.lastTapHandledMs = Date.now();
  lastKeyTapMs = now;
  lastKeyChar = char;
  if (ev?.currentTarget) {
    const b = ev.currentTarget;
    b.classList.add('kb-flash');
    setTimeout(() => b.classList.remove('kb-flash'), 120);
  }
  try { navigator.vibrate?.(12); } catch (_) {}
  resetKeyboardAutoHideTimer();
  window.wakeScreenAndResetDimTimer?.();

  if (char === 'BACKSPACE') {
    input.value = Array.from(cur).slice(0, -1).join('');
  } else if (isEmoji) {
    const needsSpace = cur.length > 0 && !cur.endsWith(' ') && /[A-Za-z0-9]$/.test(cur);
    input.value = cur + (needsSpace ? ' ' : '') + char + ' ';
  } else {
    const shouldCap = !cur.length || /[.!?]\s+$/.test(cur);
    input.value = cur + (shouldCap ? char.toUpperCase() : char.toLowerCase());
  }
  syncChatInputDisplay();
};

let lastKbHideHandledAt = 0;
window.kbHideTapped = (ev) => {
  if (ev) {
    if (ev.isPrimary === false) return;
    if (ev.type === 'pointerdown' && ev.pointerType === 'mouse' && ev.button !== 0) return;
    if (ev.cancelable) ev.preventDefault();
    ev.stopPropagation?.();
  }
  const now = Date.now();
  if (now - lastKbHideHandledAt < 500) return;
  if (now - lastKeyTapMs < 180) {
    NanaCore.logUxFriction?.('guard_reject', 'kb_hide_cooldown', { gapMs: now - lastKeyTapMs, minGapMs: 180 });
    return;
  }
  lastKbHideHandledAt = now;
  state.lastTapHandledMs = now;
  NanaCore.swallowGhostClick?.();
  window.closeSeniorKeyboard(true);
};

window.submitTypedNanaMessage = async () => {
  if (role === 'family') {
    const nativeInp = $('family-chat-native-input');
    const text = (nativeInp?.value || '').trim();
    if (!nativeInp || !text) return;
    if (Date.now() - lastChatSendMs < 4000) {
      const st = $('tg-send-status');
      if (st) { st.style.color = "#ffff00"; st.innerText = "⏳ One moment, then tap Send again"; }
      return;
    }
    nativeInp.value = "";
    document.querySelectorAll('#bulletin-modal .tg-send-btn').forEach(btn => { btn.disabled = true; });
    savedChatScrollTop = null;
    await window.sendNanaChatMessage(text);
    return;
  }
  const input = $('nana-chat-input');
  if (!input || !input.value.trim()) return;
  if (Date.now() - lastKeyTapMs < 80) {
    NanaCore.logUxFriction?.('guard_reject', 'send_after_key_guard', { gapMs: Date.now() - lastKeyTapMs, minGapMs: 80 });
    return;
  }
  if (Date.now() - lastChatSendMs < 4000) {
    NanaCore.logUxFriction?.('guard_reject', 'send_4s_cooldown', { gapMs: Date.now() - lastChatSendMs, minGapMs: 4000 });
    const st = $('tg-send-status');
    if (st) { st.style.color = "#ffff00"; st.innerText = "⏳ One moment, then tap Send again"; }
    return;
  }
  // Clean up all words in the final sentence before sending without turning mid-sentence words into Title Case
  const normalizedRaw = input.value.trim().replace(/\b[iIl]\s+an\b/g, 'I am');
  const rawTokens = normalizedRaw.split(/\s+/);
  const cleanedWords = rawTokens.map((w, idx) => {
    const capStart = idx === 0 || /[.!?]$/.test(rawTokens[idx - 1] || '');
    return autoCorrectLastWordInString(w, capStart);
  }).join(' ');
  const collapsed = collapseRestartedWordFragment(cleanedWords);
  const text = collapsed.length ? (collapsed.charAt(0).toUpperCase() + collapsed.slice(1)) : collapsed;
  input.value = "";
  savedChatScrollTop = null;
  syncChatInputDisplay();
  window.closeSeniorKeyboard(false);
  await window.sendNanaChatMessage(text);
};

document.querySelectorAll('#bulletin-modal .tg-send-btn').forEach(btn => {
  NanaCore.bindFeatherTap(btn, () => window.submitTypedNanaMessage(), { instant: true });
});

if (role === 'family') {
  const nativeInp = $('family-chat-native-input');
  const syncFamilySendBtn = () => {
    const empty = !(nativeInp?.value || '').trim().length;
    document.querySelectorAll('#bulletin-modal .tg-send-btn').forEach(btn => {
      btn.disabled = empty;
    });
  };
  syncFamilySendBtn();
  nativeInp?.addEventListener('input', syncFamilySendBtn);
  nativeInp?.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && !ev.shiftKey) {
      ev.preventDefault();
      window.submitTypedNanaMessage();
      syncFamilySendBtn();
    }
  });
} else {
  const chatDisplay = $('nana-chat-display');
  if (chatDisplay) {
    NanaCore.bindFeatherTap(chatDisplay, () => window.openSeniorKeyboard(), { instant: true });
  }
  syncChatInputDisplay();
}

window.sendNanaChatMessage = async (rawText) => {
  const text = (rawText || "").trim();
  if (!text || (Date.now() - lastChatSendMs < 4000)) return;
  lastChatSendMs = Date.now();
  const author = role === 'nana' ? 'Nana' : (NanaCore.activeFamilyMember?.name || activeFamilyMember?.name || 'Family');
  const st = $('tg-send-status');
  if (st) { st.style.color = "#ffff00"; st.innerText = "⏳ Sending message to Telegram..."; }
  try {
    const now = Date.now();
    savedChatScrollTop = null;
    forceScrollBottomNextRender = true;
    await push(refs.bulletin, { author, fromNana: role === 'nana', text, timestamp: now, ...(role === 'nana' ? { readByNanaAt: now } : {}) });
    const res = await fetch(CONFIG.googleScriptUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ secret: SERVICE_TOKEN, portalNode: PORTAL_NODE_ID, action: "nana_reply", author, text })
    });
    const data = await res.json().catch(() => null);
    if (role === 'nana' && data?.ok) {
      NanaCore.markDiagMeaningfulAction?.();
      NanaCore.logDiagEvent?.('chat', 'text_sent', `${text.length} chars`);
      document.querySelectorAll('#bulletin-modal .tg-send-btn').forEach(btn => {
        btn.classList.add('is-sent-flash');
        const prevHtml = btn.dataset.origHtml || btn.innerHTML;
        btn.dataset.origHtml = prevHtml;
        btn.innerHTML = '<span>✅ Sent!</span>';
        setTimeout(() => {
          btn.classList.remove('is-sent-flash');
          if (btn.dataset.origHtml) btn.innerHTML = btn.dataset.origHtml;
        }, 2500);
      });
    }
    if (st) {
      st.style.color = data?.ok ? "#4ade80" : "#f87171";
      st.innerText = data?.ok ? "✅ Sent to Family Telegram Group!" : `⚠️ ${data?.error || 'Telegram not linked'}`;
      setTimeout(() => { if ($('tg-send-status')) { $('tg-send-status').style.color = "#4ade80"; $('tg-send-status').innerText = "🟢 Connected to Family Group"; } }, 5000);
    }
  } catch (_) {
    if (st) {
      st.style.color = "#f87171";
      st.innerText = "⚠️ Saved on tablet";
      setTimeout(() => { if ($('tg-send-status')) { $('tg-send-status').style.color = "#4ade80"; $('tg-send-status').innerText = "🟢 Connected to Family Group"; } }, 5000);
    }
  }
};

// --- 4. BULLETIN CHAT FEED RENDERER ---
export function renderBulletinFeed(forceInitialScroll = false) {
  const container = $('bulletin-posts-container');
  if (!container) return;
  const previousScroll = container.scrollTop;
  const wasAtBottom = (container.scrollHeight - container.scrollTop - container.clientHeight) <= 60;
  const shouldScrollBottom = forceScrollBottomNextRender;
  forceScrollBottomNextRender = false;
  container.innerHTML = "";
  const validEntries = Object.entries(state.bulletinSnap || {})
    .filter(([, item]) => canCurrentUserSeeBulletinItem(item))
    .slice(-40);
  lastRenderedReadAloud = !!settings.showReadAloud;

  if (validEntries.length) {
    let newestUnread = null;
    for (let i = validEntries.length - 1; i >= 0; i--) {
      if (isMessageUnreadByNana(validEntries[i][1])) {
        newestUnread = validEntries[i][1];
        break;
      }
    }
    const previewItem = newestUnread || validEntries[validEntries.length - 1][1];
    if ($('ticker-preview-text')) {
      const previewTxt = previewItem.text || (isVoiceMessageItem(previewItem) ? '🎙️ Sent a voice message' : (isVideoChatItem(previewItem) ? '📹 Sent a video' : 'Sent a photo 📷'));
      $('ticker-preview-text').innerText = `💬 ${previewItem.author || 'Family'}: "${previewTxt}"`;
    }
  } else {
    container.innerHTML = `<div style="margin:auto;color:var(--text-muted);font-size:1.5rem;font-weight:700;padding:30px;">No messages yet. Tap below to send a voice message or open the keyboard!</div>`;
  }
  updateBulletinTickerVisibility();
  let insertedDivider = false;

  validEntries.forEach(([k, item]) => {
    try {
      const isSys = !!item.systemAlert;
      const isOut = !isSys && (!!item.fromNana || item.author?.toLowerCase() === 'nana');
      const isUnread = isMessageUnreadByNana(item);
      const isPrivate = isPrivateBulletinItem(item);
      const hasVoice = isVoiceMessageItem(item);
      const hasVideo = isVideoChatItem(item);

      if (isUnread && !insertedDivider) {
        insertedDivider = true;
        const d = document.createElement('div');
        d.id = 'first-unread-divider';
        d.className = 'tg-unread-divider';
        d.textContent = '⬇️ NEW UNREAD MESSAGES BELOW ⬇️';
        container.appendChild(d);
      }

      const b = document.createElement('div');
      b.className = `tg-bubble ${isSys ? 'system-alert' : (isOut ? 'outgoing' : 'incoming')}${isUnread ? ' unread-msg' : ''}`;
      b.dataset.msgKey = k;

      const top = document.createElement('div');
      top.className = 'tg-sender-row';
      const auth = document.createElement('span');
      auth.className = 'tg-sender-name';
      auth.textContent = isSys
        ? `🔋 ${item.author || 'Tablet Status'}`
        : (isOut ? (role === 'nana' ? '👵 Nana (You)' : '👵 Nana') : `👤 ${item.author || 'Family'}`);
      if (isPrivate) {
        const privTag = document.createElement('span');
        privTag.style.cssText = 'margin-left:8px;background:#4c1d95;color:#e9d5ff;border:1px solid #c4b5fd;border-radius:8px;padding:1px 7px;font-size:0.78rem;font-weight:800;';
        privTag.textContent = '🔒 Private';
        auth.appendChild(privTag);
      }
      if (isUnread) {
        const tag = document.createElement('span');
        tag.className = 'tg-new-tag';
        tag.textContent = 'NEW';
        auth.appendChild(tag);
      }
      top.appendChild(auth);

      if (item.timestamp) {
        const tm = document.createElement('span');
        tm.className = 'tg-msg-time';
        tm.textContent = new Date(item.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        top.appendChild(tm);
      }
      b.appendChild(top);

      const photoSrc = resolveChatPhotoUrl(item);
      const legacyFid = item.fileId || item.photoFileId || item.telegramFileId;
      if (photoSrc || legacyFid) {
        const img = document.createElement('img');
        img.className = role === 'nana' ? 'tg-chat-photo nana-scroll-photo' : 'tg-chat-photo';
        img.referrerPolicy = 'no-referrer';
        img.loading = 'eager';
        img.alt = 'Family Photo';
        if (role === 'nana') {
          img.onload = () => scheduleNanaScrollPhotoUpdate(container);
        }
        if (photoSrc) {
          img.src = photoSrc;
          img.onerror = () => {
            if (legacyFid && !img.dataset.retriedProxy) {
              img.dataset.retriedProxy = '1';
              loadLegacyPhotoIntoImg(legacyFid, img);
            }
          };
        } else {
          loadLegacyPhotoIntoImg(legacyFid, img);
        }
        if (role === 'nana') {
          b.classList.add('nana-photo-bubble');
          const stage = document.createElement('div');
          stage.className = 'tg-photo-stage';
          stage.appendChild(img);
          b.appendChild(stage);
        } else {
          b.appendChild(img);
        }
      }

      if (hasVoice && !isOut && settings.voiceMessagingEnabled !== false) {
        const voiceWrap = document.createElement('div');
        voiceWrap.innerHTML = buildVoiceMessageCardHtml(k, item);
        bindVoiceCardHandlers(voiceWrap, k);
        b.appendChild(voiceWrap);
      } else if (hasVoice && !isOut && !item.text) {
        const fallbackVoice = document.createElement('div');
        fallbackVoice.className = 'tg-msg-text';
        const durLabel = fmtVoiceDur(item.voiceDurationSec);
        fallbackVoice.textContent = `🎙️ Voice message${durLabel ? ` (${durLabel})` : ''}${role === 'family' ? ' — listen in Telegram' : ''}`;
        b.appendChild(fallbackVoice);
      }

      if (hasVideo && !isOut) {
        const vidWrap = document.createElement('div');
        vidWrap.innerHTML = buildChatVideoCardHtml(k, item);
        bindChatVideoCardHandlers(vidWrap, k);
        b.appendChild(vidWrap);
      }

      if (item.text) {
        const p = document.createElement('div');
        p.className = 'tg-msg-text';
        p.textContent = item.text;
        b.appendChild(p);
      }

      if (role === 'family' && !isSys && (photoSrc || legacyFid)) {
        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'tg-edit-caption-btn';
        editBtn.textContent = item.text ? '✏️ Edit Caption' : '➕ Add Caption';
        editBtn.onclick = () => window.editChatPhotoCaption?.(k);
        b.appendChild(editBtn);
      }

      if (role === 'family' && !isOut && !isSys) {
        const rc = document.createElement('div');
        if (hasVoice) {
          if (item.listenedByNanaAt) {
            const lt = new Date(item.listenedByNanaAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
            rc.className = 'tg-read-receipt read';
            rc.textContent = `🎧 Listened by Nana (${lt})`;
          } else {
            rc.className = 'tg-read-receipt unread';
            rc.textContent = '⏳ Not listened by Nana yet';
          }
        } else if (hasVideo) {
          if (item.watchedByNanaAt) {
            const wt = new Date(item.watchedByNanaAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
            rc.className = 'tg-read-receipt read';
            rc.textContent = `🎬 Watched by Nana (${wt})`;
          } else if (!isUnread) {
            const rt = item.readByNanaAt ? new Date(item.readByNanaAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
            rc.className = 'tg-read-receipt read';
            rc.textContent = rt ? `👁️ Seen by Nana (${rt})` : '👁️ Seen by Nana';
          } else {
            rc.className = 'tg-read-receipt unread';
            rc.textContent = '⏳ Not seen by Nana yet';
          }
        } else if (!isUnread) {
          const readTime = item.readByNanaAt ? new Date(item.readByNanaAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
          rc.className = 'tg-read-receipt read';
          rc.textContent = `✓✓ Read by Nana${readTime ? ' (' + readTime + ')' : ''}`;
        } else {
          rc.className = 'tg-read-receipt unread';
          rc.textContent = '⏳ Unread by Nana';
        }
        b.appendChild(rc);
      }

      if (item.text && settings.showReadAloud && !hasVoice && !hasVideo) {
        const btn = document.createElement('button');
        btn.className = 'tg-speak-chip';
        btn.textContent = '🔊 Read Aloud';
        btn.onclick = () => window.speakNote(`${item.author || 'Family'} says: ${item.text}`);
        b.appendChild(btn);
      }
      container.appendChild(b);
    } catch (err) {
      console.warn('Error rendering chat message:', k, err);
    }
  });

  if ($('bulletin-modal')?.style.display === 'flex' && !$('bulletin-modal')?.classList.contains('kb-fullscreen')) {
    if (forceInitialScroll) setTimeout(scrollToFirstUnreadOrBottom, 60);
    else {
      const hasUnread = !!$('first-unread-divider') || !!container.querySelector('.tg-bubble.unread-msg');
      const allowAutoBottom = shouldScrollBottom || (wasAtBottom && (role !== 'nana' || (canNanaReadScreenNow() && !hasUnread)));
      container.scrollTop = allowAutoBottom ? container.scrollHeight : previousScroll;
      setTimeout(() => {
        setupNanaChatReadObserver();
        scheduleNanaScrollPhotoUpdate(container);
        updateStickyUnreadBar(container);
      }, 60);
    }
  }
}
hooks.renderBulletinFeed = renderBulletinFeed;

let lastRenderedVoiceEnabled = !!settings.voiceMessagingEnabled;
hooks.onSettingsChanged.push((s) => {
  if (lastRenderedKbLayout !== (s.keyboardLayout || 'qwerty')) renderSeniorKeyboardLayout();
  if (s.videoVolume !== undefined) syncChatVideoVolume?.();
  if (lastRenderedReadAloud !== !!s.showReadAloud || lastRenderedVoiceEnabled !== (s.voiceMessagingEnabled !== false)) {
    lastRenderedVoiceEnabled = s.voiceMessagingEnabled !== false;
    if (!lastRenderedVoiceEnabled) {
      pauseActiveChatVoiceMessage();
      cancelNanaVoiceRecording(true);
    }
    ensureVoiceMessagingUI();
    renderBulletinFeed(false);
  }
  if ((s.nanaMessageEntryMode || 'choice') !== 'choice') {
    window.closeReplyChooser?.();
  }
  syncChatInputDisplay();
});

let lastBulletinContentSig = null;
const bulletinContentSig = (snapObj) => Object.entries(snapObj || {})
  .map(([k, v]) => `${k}|${v?.author || ''}|${v?.fromNana ? 1 : 0}|${v?.type || ''}|${v?.text || ''}|${v?.hideFromScreensaver ? 1 : 0}|${v?.timestamp || ''}|${v?.fileId || v?.photoFileId || v?.telegramFileId || v?.imageUrl || v?.photoUrl || v?.image || v?.photo || v?.mediaUrl || ''}|${v?.voiceFileId || v?.audioUrl || v?.voiceUrl || v?.audioData || ''}|${v?.videoFileId || ''}`)
  .join('\n');

function syncUnreadMarkersInPlace() {
  document.querySelectorAll('#bulletin-posts-container .tg-bubble[data-msg-key]').forEach(b => {
    if (!isMessageUnreadByNana(state.bulletinSnap[b.dataset.msgKey])) {
      b.classList.remove('unread-msg');
      b.querySelector('.tg-new-tag')?.remove();
    }
  });
  repositionUnreadDividerLive();
  updateBulletinTickerVisibility();
  updateStickyUnreadBar();
}

onValue(query(refs.bulletin, limitToLast(40)), snap => {
  state.bulletinSnap = snap.val() || {};
  if (role === 'nana') {
    const sig = bulletinContentSig(state.bulletinSnap);
    if (sig === lastBulletinContentSig && !forceScrollBottomNextRender) {
      syncUnreadMarkersInPlace();
      return;
    }
    renderBulletinFeed(false);
    syncActiveScreensaverWithBulletin();
    lastBulletinContentSig = sig;
    return;
  }
  renderBulletinFeed(false);
  renderFamilyPhotosManager();
});

// --- 5. TWO-WAY VOICE MESSAGING (LISTEN WITH -5s RESUME + SINGLE-TOUCH SPEAK NOW) ---
const VOICE_PLAY_GUARD_MS = 650;
const VOICE_REC_GUARD_MS = 900;
let lastVoiceTapAt = 0;
let activeVoiceMsgKey = null;
let activeVoiceAudio = null;
let voicePlayReqId = 0;
const voicePausedPositions = new Map();
const voiceBlobUrlCache = new Map();

function isVoiceMessageItem(item) {
  return !!(item && (item.voiceFileId || item.audioUrl || item.voiceUrl || item.audioData || item.type === 'voice'));
}

function fmtVoiceDur(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  if (!s) return '';
  const m = Math.floor(s / 60), r = s % 60;
  return m > 0 ? `${m}:${String(r).padStart(2, '0')}` : `${r}s`;
}

function findVoiceCardEl(msgKey) {
  return Array.from(document.querySelectorAll('.nana-voice-card')).find(el => el.dataset.voiceKey === msgKey) || null;
}

function bindVoiceCardHandlers(rootEl, msgKey) {
  if (!rootEl) return;
  const playBtn = rootEl.querySelector('[data-voice-action="toggle"]');
  if (playBtn) NanaCore.bindFeatherTap(playBtn, () => window.toggleChatVoiceMessage(msgKey), { instant: false, maxMovePx: 32 });
  const restartBtn = rootEl.querySelector('[data-voice-action="restart"]');
  if (restartBtn) NanaCore.bindFeatherTap(restartBtn, () => window.restartChatVoiceMessage(msgKey), { instant: false, maxMovePx: 32 });
}

function buildVoiceMessageCardHtml(msgKey, item) {
  const isPlayingThis = !!(activeVoiceMsgKey === msgKey && activeVoiceAudio && !activeVoiceAudio.paused);
  const pausedAt = voicePausedPositions.get(msgKey) || 0;
  const durLabel = fmtVoiceDur(item.voiceDurationSec);
  const listened = !!item.listenedByNanaAt;
  const btnText = isPlayingThis
    ? '⏸️ PAUSE VOICE MESSAGE'
    : (pausedAt > 0 ? '▶️ RESUME (5s BACK)' : (listened ? '▶️ PLAY AGAIN' : '▶️ PLAY VOICE MESSAGE'));
  const btnBg = isPlayingThis ? '#b45309' : (listened ? '#334155' : '#059669');
  const restartBtn = (pausedAt > 0 && !isPlayingThis)
    ? `<button type="button" data-voice-action="restart" style="margin-top:6px;width:100%;padding:10px;border-radius:12px;border:2px solid #94a3b8;background:#1e293b;color:#e2e8f0;font-size:1.1rem;font-weight:800;cursor:pointer;">↺ Restart from Beginning</button>`
    : '';
  return `<div class="nana-voice-card" data-voice-key="${esc(msgKey)}" style="margin:8px 0;">
    <button type="button" class="nana-voice-play-btn" data-voice-action="toggle" style="width:100%;padding:16px 14px;border-radius:16px;border:3px solid #fef08a;background:${btnBg};color:#fff;font-size:1.35rem;font-weight:900;cursor:pointer;">
      ${btnText}${durLabel ? ` (${esc(durLabel)})` : ''}
    </button>
    ${restartBtn}
    <div class="nana-voice-status" style="margin-top:4px;font-size:0.95rem;color:#cbd5e1;font-weight:700;"></div>
  </div>`;
}

function refreshVoiceCardUI(msgKey, statusMsg = '') {
  const card = findVoiceCardEl(msgKey);
  const item = state.bulletinSnap[msgKey];
  if (!card || !item) return;
  const tmp = document.createElement('div');
  tmp.innerHTML = buildVoiceMessageCardHtml(msgKey, item);
  const newCard = tmp.firstElementChild;
  if (!newCard) return;
  bindVoiceCardHandlers(newCard, msgKey);
  card.replaceWith(newCard);
  if (statusMsg) {
    const st = newCard.querySelector('.nana-voice-status');
    if (st) st.textContent = statusMsg;
  }
}

function pauseActiveChatVoiceMessage() {
  voicePlayReqId++;
  if (!activeVoiceAudio || !activeVoiceMsgKey) return;
  const k = activeVoiceMsgKey;
  if (!activeVoiceAudio.paused && !activeVoiceAudio.ended) {
    voicePausedPositions.set(k, activeVoiceAudio.currentTime || 0);
    activeVoiceAudio.pause();
  }
  refreshVoiceCardUI(k);
}

async function resolveVoiceAudioUrl(item) {
  const direct = item.audioUrl || item.voiceUrl || item.audioData;
  if (direct) return direct;
  const fid = item.voiceFileId;
  if (!fid) return null;
  if (voiceBlobUrlCache.has(fid)) return voiceBlobUrlCache.get(fid);
  const proxyUrl = `${CONFIG.googleScriptUrl}?action=get_audio&fileId=${encodeURIComponent(fid)}&secret=${encodeURIComponent(SERVICE_TOKEN)}`;
  const res = await fetch(proxyUrl);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  if (ct.includes('application/json')) {
    const data = await res.json();
    const url = data.dataUrl || (data.base64 ? `data:${data.mimeType || 'audio/ogg'};base64,${data.base64}` : null);
    if (!url) throw new Error(data.error || 'No audio data');
    setBoundedBlobCache(voiceBlobUrlCache, fid, url, 15);
    return url;
  }
  const blob = await res.blob();
  const objUrl = URL.createObjectURL(blob);
  setBoundedBlobCache(voiceBlobUrlCache, fid, objUrl, 15);
  return objUrl;
}

async function markVoiceListenedByNana(msgKey) {
  if (role !== 'nana' || !msgKey) return;
  const item = state.bulletinSnap[msgKey];
  if (!item || item.listenedByNanaAt) return;
  const now = Date.now();
  item.listenedByNanaAt = now;
  item.readByNanaAt = item.readByNanaAt || now;
  syncUnreadMarkersInPlace();
  update(ref(db, `${basePath}/bulletin/${msgKey}`), {
    listenedByNanaAt: now,
    readByNanaAt: item.readByNanaAt
  }).catch(() => {});
}

window.toggleChatVoiceMessage = async (msgKey) => {
  if (settings.voiceMessagingEnabled === false) return;
  const now = Date.now();
  if (now - lastVoiceTapAt < VOICE_PLAY_GUARD_MS) {
    NanaCore.logUxFriction?.('guard_reject', 'voice_play_guard', { gapMs: now - lastVoiceTapAt, minGapMs: VOICE_PLAY_GUARD_MS });
    return; // Shaky-finger debounce
  }
  lastVoiceTapAt = now;

  const item = state.bulletinSnap[msgKey];
  if (!item) return;

  if (activeVoiceMsgKey === msgKey && activeVoiceAudio && !activeVoiceAudio.paused) {
    voicePlayReqId++;
    voicePausedPositions.set(msgKey, activeVoiceAudio.currentTime || 0);
    activeVoiceAudio.pause();
    refreshVoiceCardUI(msgKey, '⏸️ Paused — tap Resume to hear from 5s earlier');
    return;
  }

  if (activeVoiceMsgKey && activeVoiceMsgKey !== msgKey) {
    pauseActiveChatVoiceMessage();
  }
  const reqId = ++voicePlayReqId;

  window.stopRadioAndSync?.(false);
  hooks.pauseVideo?.('voice_message');
  window.wakeScreenAndResetDimTimer?.();

  try {
    refreshVoiceCardUI(msgKey, '⏳ Loading voice message...');
    if (!activeVoiceAudio || activeVoiceMsgKey !== msgKey) {
      const src = await resolveVoiceAudioUrl(item);
      if (reqId !== voicePlayReqId || $('bulletin-modal')?.style.display !== 'flex' || (state.currentState && state.currentState !== 'idle')) {
        refreshVoiceCardUI(msgKey, '');
        return;
      }
      if (!src) throw new Error('Audio unavailable');
      if (activeVoiceAudio) {
        try {
          activeVoiceAudio.pause();
          activeVoiceAudio.removeAttribute('src');
          activeVoiceAudio.load();
        } catch (_) {}
      }
      activeVoiceAudio = new Audio(src);
      activeVoiceMsgKey = msgKey;
      activeVoiceAudio.ontimeupdate = () => {
        if (!activeVoiceAudio || activeVoiceMsgKey !== msgKey) return;
        const dur = Number(activeVoiceAudio.duration) || Number(item.voiceDurationSec) || 0;
        const cur = Number(activeVoiceAudio.currentTime) || 0;
        if ((dur > 0 && cur / dur >= 0.8) || (dur === 0 && cur >= 3)) {
          markVoiceListenedByNana(msgKey);
        }
      };
      activeVoiceAudio.onended = () => {
        voicePausedPositions.delete(msgKey);
        markVoiceListenedByNana(msgKey);
        activeVoiceMsgKey = null;
        refreshVoiceCardUI(msgKey, '✅ Finished');
      };
      activeVoiceAudio.onerror = () => {
        activeVoiceMsgKey = null;
        refreshVoiceCardUI(msgKey, '⚠️ Could not play this voice message');
      };
    }

    const pausedAt = voicePausedPositions.get(msgKey) || 0;
    if (pausedAt > 0) {
      try { activeVoiceAudio.currentTime = Math.max(0, pausedAt - 5); } catch (_) {}
    }
    await activeVoiceAudio.play();
    if (reqId !== voicePlayReqId || $('bulletin-modal')?.style.display !== 'flex' || (state.currentState && state.currentState !== 'idle')) {
      pauseActiveChatVoiceMessage();
      return;
    }
    refreshVoiceCardUI(msgKey, '🔊 Playing...');
  } catch (err) {
    if (reqId !== voicePlayReqId) return;
    console.warn('Voice playback failed:', err);
    activeVoiceMsgKey = null;
    refreshVoiceCardUI(msgKey, '⚠️ Could not load voice message');
  }
};

window.restartChatVoiceMessage = async (msgKey) => {
  const now = Date.now();
  if (now - lastVoiceTapAt < VOICE_PLAY_GUARD_MS) return;
  lastVoiceTapAt = now;
  voicePausedPositions.delete(msgKey);
  if (activeVoiceMsgKey === msgKey && activeVoiceAudio) {
    try { activeVoiceAudio.currentTime = 0; } catch (_) {}
  }
  lastVoiceTapAt = 0; // Allow immediate play via toggleChatVoiceMessage
  return window.toggleChatVoiceMessage(msgKey);
};

window.stopChatVoiceAudio = () => {
  voicePlayReqId++;
  const prevKey = activeVoiceMsgKey;
  if (activeVoiceAudio) {
    try {
      activeVoiceAudio.pause();
      activeVoiceAudio.removeAttribute('src');
      activeVoiceAudio.load();
    } catch (_) {}
    activeVoiceAudio = null;
  }
  activeVoiceMsgKey = null;
  if (prevKey) refreshVoiceCardUI(prevKey, '');
};

// --- Single-Touch Voice Recording ("SPEAK NOW") ---
let activeRecorder = null;
let activeRecStream = null;
let activeRecChunks = [];
let recTimerInterval = null;
let recCallWatchInterval = null;
let recVadInterval = null;
let recGuardTimeout = null;
let recTailStopTimeout = null;
let recMicSource = null;
let recMicFilter = null;
let recMicAnalyser = null;
let recStartedAtMs = 0;
let recDeadlineMs = 0;
let recHardDeadlineMs = 0;
let recLastSpeechAtMs = 0;
let recNoSpeechStartMs = 0;
let recTotalSpeechMs = 0;
let recPeakVoiceRms = 0;
let recRmsSum = 0;
let recRmsCount = 0;
let recLastNoiseFloor = 0;
let recLastSpeechThreshold = 0;
let recLastHoldThreshold = 0;
let recLastTvNoise = false;
let recActiveSilenceSec = 6;
let recActiveTvGuardMode = 'normal';
let recLastHeardUiMs = 0;
let recVadAvailable = false;
let recManualDone = false;
let recStopping = false;
let recStopReason = 'unknown';
let recCancelled = false;
let recFirstSpeechAtMs = 0;   // Start of her message, so the quiet before it can be cut
let recDoneShownAtMs = 0;
let recEarlyTaps = 0;         // Taps on the screen before any voice was heard, logged once per recording
let recPrompt = null;         // The spoken "I'm listening" while it plays
let recPromptStartMs = 0;
let recPromptEndMs = 0;
let recPromptHeard = false;   // Did this tablet really speak it?
let recDiscardAskedAtMs = 0; // Set while Nana is being asked whether to throw a recording away

// Was enough real speech heard to send? Tuned for raw mic (agc=false, ns=false) so soft speech
// is never rejected. Short replies ("Yes", "Love you") are only ~200-300ms of detected speech.
const VOICE_MIN_PEAK_RMS = 0.012;
const VOICE_CLEAR_PEAK_RMS = 0.022;
const VOICE_LEAD_IN_MS = 2500; // Kept before the first detected word, in case she started softly
function heardEnoughSpeechToSend() {
  if (recPeakVoiceRms < VOICE_MIN_PEAK_RMS) return false;
  const minSpeechMs = recPeakVoiceRms >= VOICE_CLEAR_PEAK_RMS ? 200 : 500;
  return recTotalSpeechMs >= minSpeechMs;
}

// --- WebM/Opus -> True Seekable OGG/Opus Remuxer (RFC 3533 / RFC 7845) ---
// Chrome/Android MediaRecorder produces unseekable fragmented MP4 or duration-less WebM.
// Remuxing raw WebM Opus packets into a real OGG/Opus container gives Telegram accurate
// duration, waveform, and full progress-bar scrubbing with zero re-encoding.
const OGG_CRC_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let r = i << 24;
    for (let j = 0; j < 8; j++) {
      r = (r & 0x80000000) ? ((r << 1) ^ 0x04c11db7) : (r << 1);
    }
    tbl[i] = r >>> 0;
  }
  return tbl;
})();

function oggCrc32(bytes) {
  let crc = 0;
  for (let i = 0; i < bytes.length; i++) {
    crc = ((crc << 8) ^ OGG_CRC_TABLE[((crc >>> 24) ^ bytes[i]) & 0xff]) >>> 0;
  }
  return crc >>> 0;
}

function getOpusPacketSamples48k(pkt) {
  if (!pkt || pkt.length < 1) return 960;
  const toc = pkt[0];
  const cfg = (toc >>> 3) & 0x1f;
  let frameSamples = 960;
  if (cfg < 12) {
    frameSamples = [480, 960, 1920, 2880][cfg & 3];
  } else if (cfg < 16) {
    frameSamples = [480, 960][cfg & 1];
  } else {
    frameSamples = [120, 240, 480, 960][cfg & 3];
  }
  const code = toc & 0x03;
  if (code === 0) return frameSamples;
  if (code === 1 || code === 2) return frameSamples * 2;
  if (pkt.length >= 2) {
    const count = pkt[1] & 0x3f;
    if (count > 0) return frameSamples * count;
  }
  return frameSamples;
}

function readEbmlVint(u8, offset, keepMarkerBit) {
  if (offset >= u8.length) return null;
  const first = u8[offset];
  if (first === 0) return null;
  let len = 1;
  let mask = 0x80;
  while (len <= 8 && (first & mask) === 0) {
    mask >>>= 1;
    len++;
  }
  if (len > 8 || offset + len > u8.length) return null;
  let val = keepMarkerBit ? first : (first & (mask - 1));
  let allOnes = (!keepMarkerBit) && ((first & (mask - 1)) === (mask - 1));
  for (let i = 1; i < len; i++) {
    val = val * 256 + u8[offset + i];
    if (u8[offset + i] !== 0xff) allOnes = false;
  }
  return { val, len, unknown: allOnes };
}

function extractOpusFramesFromBlock(blockBytes) {
  const frames = [];
  const trk = readEbmlVint(blockBytes, 0, false);
  if (!trk) return frames;
  let pos = trk.len + 2; // skip track number + int16 timecode
  if (pos >= blockBytes.length) return frames;
  const flags = blockBytes[pos++];
  const lacing = (flags >>> 1) & 0x03;

  if (lacing === 0) {
    if (pos < blockBytes.length) frames.push(blockBytes.subarray(pos));
    return frames;
  }
  if (pos >= blockBytes.length) return frames;
  const frameCount = blockBytes[pos++] + 1;
  if (lacing === 2) {
    const rem = blockBytes.length - pos;
    if (rem > 0 && rem % frameCount === 0) {
      const sz = rem / frameCount;
      for (let i = 0; i < frameCount; i++) {
        frames.push(blockBytes.subarray(pos + i * sz, pos + (i + 1) * sz));
      }
    }
    return frames;
  }
  const sizes = [];
  if (lacing === 1) {
    for (let i = 0; i < frameCount - 1 && pos < blockBytes.length; i++) {
      let sz = 0;
      while (pos < blockBytes.length) {
        const b = blockBytes[pos++];
        sz += b;
        if (b < 255) break;
      }
      sizes.push(sz);
    }
  } else if (lacing === 3) {
    const firstSz = readEbmlVint(blockBytes, pos, false);
    if (!firstSz) return frames;
    pos += firstSz.len;
    let prev = firstSz.val;
    sizes.push(prev);
    for (let i = 1; i < frameCount - 1 && pos < blockBytes.length; i++) {
      const d = readEbmlVint(blockBytes, pos, false);
      if (!d) break;
      pos += d.len;
      const bias = Math.pow(2, 7 * d.len - 1) - 1;
      prev += (d.val - bias);
      sizes.push(prev);
    }
  }
  let used = 0;
  for (const sz of sizes) {
    if (sz < 0 || pos + used + sz > blockBytes.length) return frames;
    frames.push(blockBytes.subarray(pos + used, pos + used + sz));
    used += sz;
  }
  if (pos + used < blockBytes.length) {
    frames.push(blockBytes.subarray(pos + used));
  }
  return frames;
}

function buildOggPage(packets, { headerType = 0, granule = 0, serial = 1, seqNo = 0 }) {
  const segs = [];
  let payloadLen = 0;
  for (const pkt of packets) {
    payloadLen += pkt.length;
    let rem = pkt.length;
    while (rem >= 255) {
      segs.push(255);
      rem -= 255;
    }
    segs.push(rem);
  }
  const headerLen = 27 + segs.length;
  const page = new Uint8Array(headerLen + payloadLen);
  const dv = new DataView(page.buffer);
  page[0] = 0x4f; page[1] = 0x67; page[2] = 0x67; page[3] = 0x53; // "OggS"
  page[4] = 0;
  page[5] = headerType;
  const gLo = granule >>> 0;
  const gHi = Math.floor(granule / 0x100000000) >>> 0;
  dv.setUint32(6, gLo, true);
  dv.setUint32(10, gHi, true);
  dv.setUint32(14, serial >>> 0, true);
  dv.setUint32(18, seqNo >>> 0, true);
  dv.setUint32(22, 0, true);
  page[26] = segs.length;
  for (let i = 0; i < segs.length; i++) page[27 + i] = segs[i];
  let off = headerLen;
  for (const pkt of packets) {
    page.set(pkt, off);
    off += pkt.length;
  }
  dv.setUint32(22, oggCrc32(page), true);
  return page;
}

export function remuxWebmOpusToOgg(arrayBuffer, skipMs = 0) {
  const u8 = new Uint8Array(arrayBuffer);
  if (u8.length < 16 || u8[0] !== 0x1a || u8[1] !== 0x45 || u8[2] !== 0xdf || u8[3] !== 0xa3) {
    return null; // Not EBML/WebM
  }

  const CONTAINER_IDS = new Set([0x18538067, 0x1654ae6b, 0xae, 0xe1, 0x1f43b675, 0xa0]);
  let opusHead = null;
  let channels = 1;
  let codecId = '';
  const packets = [];

  let pos = 0;
  while (pos < u8.length) {
    const idRes = readEbmlVint(u8, pos, true);
    if (!idRes) break;
    pos += idRes.len;
    const szRes = readEbmlVint(u8, pos, false);
    if (!szRes) break;
    pos += szRes.len;

    const id = idRes.val;
    if (CONTAINER_IDS.has(id)) {
      continue; // Walk directly into container children (handles unknown-size Segment/Cluster)
    }
    if (szRes.unknown) break;
    const dataEnd = Math.min(u8.length, pos + szRes.val);
    const slice = u8.subarray(pos, dataEnd);

    if (id === 0x86) {
      codecId = String.fromCharCode(...slice);
    } else if (id === 0x63a2 && slice.length >= 19) {
      // Check "OpusHead" magic
      if (slice[0] === 0x4f && slice[1] === 0x70 && slice[2] === 0x75 && slice[3] === 0x73 &&
          slice[4] === 0x48 && slice[5] === 0x65 && slice[6] === 0x61 && slice[7] === 0x64) {
        opusHead = slice.slice(0);
      }
    } else if (id === 0x9f && slice.length > 0) {
      let ch = 0;
      for (let i = 0; i < slice.length; i++) ch = ch * 256 + slice[i];
      if (ch >= 1 && ch <= 2) channels = ch;
    } else if (id === 0xa3 || id === 0xa1) {
      const frames = extractOpusFramesFromBlock(slice);
      for (const f of frames) {
        if (f.length > 0) packets.push(f);
      }
    }
    pos = dataEnd;
  }

  if (!packets.length || (codecId && !codecId.toUpperCase().includes('OPUS'))) {
    return null;
  }

  // Leave out whole packets from the start, always keeping at least the last second
  let skipSamples = Math.min(skipMs * 48, packets.reduce((n, p) => n + getOpusPacketSamples48k(p), 0) - 48000);
  while (packets.length && skipSamples >= getOpusPacketSamples48k(packets[0])) {
    skipSamples -= getOpusPacketSamples48k(packets.shift());
  }

  if (!opusHead) {
    opusHead = new Uint8Array(19);
    const hdrDv = new DataView(opusHead.buffer);
    [0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64].forEach((b, i) => { opusHead[i] = b; }); // "OpusHead"
    opusHead[8] = 1;            // Version 1
    opusHead[9] = channels;     // Channel count
    hdrDv.setUint16(10, 312, true);   // Standard pre-skip (6.5ms @ 48kHz)
    hdrDv.setUint32(12, 48000, true); // Input sample rate
    hdrDv.setInt16(16, 0, true);      // Output gain
    opusHead[18] = 0;                 // Channel mapping family 0
  }
  const preSkip = new DataView(opusHead.buffer, opusHead.byteOffset, opusHead.byteLength).getUint16(10, true);

  const vendor = 'NanaPhone';
  const opusTags = new Uint8Array(16 + vendor.length);
  const tagDv = new DataView(opusTags.buffer);
  [0x4f, 0x70, 0x75, 0x73, 0x54, 0x61, 0x67, 0x73].forEach((b, i) => { opusTags[i] = b; }); // "OpusTags"
  tagDv.setUint32(8, vendor.length, true);
  for (let i = 0; i < vendor.length; i++) opusTags[12 + i] = vendor.charCodeAt(i);
  tagDv.setUint32(12 + vendor.length, 0, true); // 0 user comments

  const serial = (Math.floor(Math.random() * 0x7ffffffe) + 1) >>> 0;
  const pages = [];
  let seqNo = 0;
  pages.push(buildOggPage([opusHead], { headerType: 0x02, granule: 0, serial, seqNo: seqNo++ }));
  pages.push(buildOggPage([opusTags], { headerType: 0x00, granule: 0, serial, seqNo: seqNo++ }));

  let curBatch = [];
  let curSegs = 0;
  let totalSamples = 0;

  for (let i = 0; i < packets.length; i++) {
    const pkt = packets[i];
    const pktSegs = Math.floor(pkt.length / 255) + 1;
    if (curBatch.length > 0 && (curBatch.length >= 20 || curSegs + pktSegs > 255)) {
      pages.push(buildOggPage(curBatch, { headerType: 0x00, granule: totalSamples, serial, seqNo: seqNo++ }));
      curBatch = [];
      curSegs = 0;
    }
    curBatch.push(pkt);
    curSegs += pktSegs;
    totalSamples += getOpusPacketSamples48k(pkt);
  }
  if (curBatch.length > 0) {
    const finalGranule = Math.max(totalSamples, preSkip + 960);
    pages.push(buildOggPage(curBatch, { headerType: 0x04, granule: finalGranule, serial, seqNo: seqNo++ }));
  }

  let totalLen = 0;
  for (const p of pages) totalLen += p.length;
  const out = new Uint8Array(totalLen);
  let off = 0;
  for (const p of pages) {
    out.set(p, off);
    off += p.length;
  }

  const durationSec = Math.max(1, Math.round(Math.max(0, totalSamples - preSkip) / 48000));
  return { bytes: out, durationSec };
}

function playVoiceChime() {
  try {
    const ctx = NanaCore.audioCtx;
    if (ctx.state === 'suspended') ctx.resume();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(660, ctx.currentTime);
    osc.frequency.setValueAtTime(880, ctx.currentTime + 0.12);
    gain.gain.setValueAtTime(0.18, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.3);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.32);
  } catch (_) {}
}

// Says "I'm listening" out loud. Voice detection waits until it ends, so the tablet never hears itself as Nana.
function speakRecordingPrompt() {
  if (recPrompt || settings.voiceRecordingPrompt === false || !('speechSynthesis' in window)) return;
  const u = new SpeechSynthesisUtterance("I'm listening. Just start talking.");
  u.lang = 'en-GB';
  u.rate = Number(settings.speechRate) || 0.9;
  u.volume = 0.35; // Quiet, so it doesn't make her jump
  const finish = () => { if (recPrompt === u) endRecordingPrompt(); };
  let started = false;
  u.onstart = () => { started = true; if (recPrompt === u) recPromptHeard = true; };
  u.onend = finish;
  u.onerror = finish;
  recPrompt = u;
  recPromptStartMs = Date.now();
  setTimeout(() => { if (!started) finish(); }, 800); // This tablet can't speak: carry on without it
  setTimeout(finish, 5000);
  try {
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(u);
  } catch (_) { finish(); }
}

function endRecordingPrompt() {
  if (!recPrompt) return;
  recPrompt = null;
  recPromptEndMs = Date.now();
  try { window.speechSynthesis.cancel(); } catch (_) {}
}

// How much quiet to cut from the start of the message
function getQuietStartMs() {
  if (!recFirstSpeechAtMs) return 0;
  let keepFrom = recFirstSpeechAtMs - VOICE_LEAD_IN_MS;
  if (recPromptEndMs > keepFrom) {
    // Heard the moment the prompt ended: she was probably talking over it, so keep that part too
    const talkedOverPrompt = recFirstSpeechAtMs - recPromptEndMs < 400;
    keepFrom = talkedOverPrompt ? recPromptStartMs : recPromptEndMs;
  }
  const quietMs = keepFrom - recStartedAtMs;
  return quietMs > 500 ? quietMs : 0;
}

function logEarlyTaps() {
  if (!recEarlyTaps) return;
  const entry = { earlyTaps: recEarlyTaps, promptSpoken: recPromptHeard, promptOff: settings.voiceRecordingPrompt === false, peakRms: Number(recPeakVoiceRms.toFixed(3)) };
  recEarlyTaps = 0;
  // Slightly later, so it isn't dropped for arriving together with the recording's own result
  setTimeout(() => NanaCore.logUxFriction?.('voice_friction', 'Tapped before speaking', entry), 500);
}

function stopRecStreams() {
  endRecordingPrompt();
  logEarlyTaps();
  clearInterval(recTimerInterval);
  clearInterval(recCallWatchInterval);
  clearInterval(recVadInterval);
  clearTimeout(recGuardTimeout);
  clearTimeout(recTailStopTimeout);
  recTimerInterval = null;
  recCallWatchInterval = null;
  recVadInterval = null;
  recGuardTimeout = null;
  recTailStopTimeout = null;
  if (recMicSource) {
    try { recMicSource.disconnect(); } catch (_) {}
    recMicSource = null;
  }
  if (recMicFilter) {
    try { recMicFilter.disconnect(); } catch (_) {}
    recMicFilter = null;
  }
  if (recMicAnalyser) {
    try { recMicAnalyser.disconnect(); } catch (_) {}
    recMicAnalyser = null;
  }
  if (activeRecStream) {
    try { activeRecStream.getTracks().forEach(t => t.stop()); } catch (_) {}
    activeRecStream = null;
  }
}

function requestStopActiveRecorder(recorder, reason, tailMs = 0) {
  if (recStopping || !recorder || recorder.state !== 'recording') return;
  recStopping = true;
  recStopReason = reason || 'unknown';
  clearInterval(recVadInterval);
  clearInterval(recTimerInterval);
  recVadInterval = null;
  recTimerInterval = null;
  const finishStop = () => {
    recTailStopTimeout = null;
    if (!recorder || recorder.state !== 'recording') return;
    try { recorder.requestData(); } catch (_) {}
    try { recorder.stop(); } catch (_) { cancelNanaVoiceRecording(true); }
  };
  if (tailMs > 0) {
    clearTimeout(recTailStopTimeout);
    recTailStopTimeout = setTimeout(finishStop, tailMs);
  } else {
    finishStop();
  }
}

let isAcquiringMic = false;
let recSessionId = 0;

// One line per voice message for the 48h report: how it ended, with the microphone levels that explain why
function logVoiceOutcome(outcome, reason, durSec = (Date.now() - recStartedAtMs) / 1000) {
  const avg = recRmsCount > 0 ? recRmsSum / recRmsCount : 0;
  NanaCore.logDiagEvent?.('chat', `voice_${outcome}`,
    `${reason} [mic peak=${recPeakVoiceRms.toFixed(3)} avg=${avg.toFixed(3)} needed=${recLastSpeechThreshold.toFixed(3)} speech=${(recTotalSpeechMs / 1000).toFixed(1)}s ns=${settings.voiceNoiseSuppression !== false ? 'on' : 'off'}]`,
    { dur: durSec });
}

function showDiscardQuestion(show) {
  recDiscardAskedAtMs = show ? Date.now() : 0;
  const box = $('nana-rec-discard-ask');
  if (box) box.style.display = show ? 'flex' : 'none';
}

function cancelNanaVoiceRecording(silent = false) {
  showDiscardQuestion(false);
  recCancelled = true;
  recStopping = false;
  recSessionId++;
  isAcquiringMic = false;
  if (activeRecorder && activeRecorder.state !== 'inactive') {
    try { activeRecorder.stop(); } catch (_) {}
  }
  activeRecorder = null;
  stopRecStreams();
  const ov = $('nana-voice-record-overlay');
  if (ov) ov.style.display = 'none';
  if (!silent && $('tg-send-status')) {
    $('tg-send-status').innerText = 'Voice message cancelled';
    setTimeout(() => { if ($('tg-send-status')) $('tg-send-status').innerText = '🟢 Connected to Family Group'; }, 2500);
  }
}

let voiceToastTimer = null;
function showVoiceFeedbackToast(title, subtitle = '', tone = 'ok', durationMs = 3600) {
  let toast = $('nana-voice-feedback-toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'nana-voice-feedback-toast';
    toast.style.cssText = 'display:none;position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);z-index:10015;width:min(540px,90vw);padding:26px 24px;border-radius:26px;border:4px solid #fff;text-align:center;box-shadow:0 16px 42px rgba(0,0,0,0.85);pointer-events:none;';
    document.body.appendChild(toast);
  }
  const bg = tone === 'warn' ? 'rgba(120,53,15,0.97)' : 'rgba(6,78,59,0.97)';
  const borderCol = tone === 'warn' ? '#fde047' : '#4ade80';
  toast.style.background = bg;
  toast.style.borderColor = borderCol;
  toast.innerHTML = `
    <div style="font-size:clamp(1.65rem,4vw,2.2rem);font-weight:900;color:#fff;margin-bottom:${subtitle ? '8px' : '0'};">${esc(title)}</div>
    ${subtitle ? `<div style="font-size:clamp(1.1rem,2.6vw,1.35rem);font-weight:800;color:#fef08a;">${esc(subtitle)}</div>` : ''}
  `;
  toast.style.display = 'block';
  clearTimeout(voiceToastTimer);
  voiceToastTimer = setTimeout(() => {
    if ($('nana-voice-feedback-toast')) $('nana-voice-feedback-toast').style.display = 'none';
  }, durationMs);
}

// Until her voice is heard there is no button at all, just "I'm listening": a button there got pressed instead of spoken to
function setVoiceDoneButtonState(readyToSend) {
  const doneBtn = $('nana-rec-done-btn');
  const listeningEl = $('nana-rec-listening');
  if (!doneBtn || !listeningEl) return;
  if (readyToSend && doneBtn.style.display === 'none') recDoneShownAtMs = Date.now();
  doneBtn.dataset.voiceReady = readyToSend ? '1' : '0';
  doneBtn.style.display = readyToSend ? '' : 'none';
  listeningEl.style.display = readyToSend ? 'none' : 'flex';
}

function ensureVoiceRecordOverlay() {
  if ($('nana-voice-record-overlay')) return $('nana-voice-record-overlay');
  const ov = document.createElement('div');
  ov.id = 'nana-voice-record-overlay';
  // Send fills the lower half because that is where Nana taps; Cancel sits alone in the opposite top corner
  ov.style.cssText = 'display:none;position:fixed;inset:0;z-index:9999;background:rgba(2,6,23,0.97);flex-direction:column;align-items:center;padding:72px 20px 20px 20px;text-align:center;';
  ov.innerHTML = `
    <div style="display:flex;justify-content:space-between;width:100%;min-height:58px;">
      <button type="button" id="nana-rec-cancel-btn" style="padding:12px 22px;border-radius:16px;border:2px solid #f87171;background:#7f1d1d;color:#fee2e2;font-size:1.2rem;font-weight:900;cursor:pointer;">✖ Cancel</button>
      <button type="button" id="nana-rec-more-btn" style="padding:12px 22px;border-radius:16px;border:2px solid #38bdf8;background:#0f172a;color:#bae6fd;font-size:1.2rem;font-weight:800;cursor:pointer;">➕ More Time (+15s)</button>
    </div>
    <div id="nana-rec-headline" style="font-size:clamp(2.1rem,5vw,3.2rem);font-weight:900;color:#fef08a;letter-spacing:1px;margin-bottom:6px;pointer-events:none;">🎙️ Getting microphone ready…</div>
    <div id="nana-rec-countdown" style="font-size:clamp(1.1rem,2.6vw,1.4rem);font-weight:800;color:#cbd5e1;margin-bottom:6px;pointer-events:none;">Just talk normally to the tablet</div>
    <div style="width:min(560px,90vw);padding:4px 0;margin-bottom:6px;pointer-events:none;">
      <div id="nana-rec-mic-label" style="font-size:clamp(1.05rem,2.4vw,1.25rem);font-weight:800;color:#7dd3fc;margin-bottom:6px;pointer-events:none;">Listening…</div>
      <div style="width:100%;height:14px;background:#1e293b;border-radius:999px;overflow:hidden;pointer-events:none;">
        <div id="nana-rec-mic-bar" style="width:8%;height:100%;background:#38bdf8;border-radius:999px;transition:width 0.09s linear, background-color 0.15s ease;"></div>
      </div>
    </div>
    <div style="width:min(560px,90vw);height:6px;background:#1e293b;border-radius:999px;overflow:hidden;margin-bottom:6px;pointer-events:none;">
      <div id="nana-rec-progress" style="width:100%;height:100%;background:#22c55e;transition:width 0.25s linear;"></div>
    </div>
    <div id="nana-rec-auto-status" style="font-size:clamp(1.05rem,2.5vw,1.25rem);font-weight:800;color:#bae6fd;min-height:1.4em;margin-bottom:8px;max-width:min(700px,90vw);pointer-events:none;"></div>
    <div id="nana-rec-listening" style="flex:1;width:100%;min-height:120px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;color:#fff;font-weight:900;">
      <div style="font-size:clamp(2.4rem,6.5vw,4.4rem);">👂 I’m listening</div>
      <div style="font-size:clamp(1.6rem,4vw,2.6rem);color:#fef08a;">Just talk. No need to press anything.</div>
    </div>
    <button type="button" id="nana-rec-done-btn" style="display:none;flex:1;width:100%;min-height:120px;padding:20px;border-radius:28px;border:5px solid #fff;background:#16a34a;color:#fff;font-size:clamp(2.2rem,5.5vw,3.6rem);font-weight:900;cursor:pointer;box-shadow:0 10px 28px rgba(0,0,0,0.45);">✅ Done — Send</button>
    <div id="nana-rec-discard-ask" style="display:none;position:absolute;inset:0;background:#020617;flex-direction:column;align-items:center;gap:18px;padding:82px 20px 20px 20px;">
      <div style="font-size:clamp(2rem,5vw,3rem);font-weight:900;color:#fef08a;">Throw this message away?</div>
      <button type="button" id="nana-rec-discard-yes" style="width:min(620px,90vw);padding:24px;border-radius:20px;border:3px solid #f87171;background:#7f1d1d;color:#fee2e2;font-size:1.7rem;font-weight:900;cursor:pointer;">🗑️ Yes, throw it away</button>
      <button type="button" id="nana-rec-discard-no" style="flex:1;width:100%;border-radius:28px;border:5px solid #fff;background:#16a34a;color:#fff;font-size:clamp(2.2rem,5.5vw,3.4rem);font-weight:900;cursor:pointer;">👍 No, keep my message</button>
    </div>
  `;
  document.body.appendChild(ov);

  ov.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button') || $('nana-rec-listening').style.display === 'none') return;
    if (activeRecorder?.state !== 'recording' || recDiscardAskedAtMs) return;
    recEarlyTaps++;
    if (Date.now() - recPromptEndMs > 4000) speakRecordingPrompt();
  });
  NanaCore.bindFeatherTap($('nana-rec-done-btn'), () => {
    const gap = Date.now() - recStartedAtMs;
    if (gap < VOICE_REC_GUARD_MS) {
      NanaCore.logUxFriction?.('guard_reject', 'voice_rec_done_guard', { gapMs: gap, minGapMs: VOICE_REC_GUARD_MS });
      return;
    }
    // It has only just appeared, so this tap was probably meant for the screen before it
    if (Date.now() - recDoneShownAtMs < 1200) return;
    recManualDone = true;
    if (activeRecorder && activeRecorder.state === 'recording') {
      requestStopActiveRecorder(activeRecorder, 'manual_done', 250);
    } else {
      cancelNanaVoiceRecording(true);
    }
  }, { instant: false, maxMovePx: 32 });
  NanaCore.bindFeatherTap($('nana-rec-more-btn'), () => {
    recDeadlineMs += 15000;
    if (recDeadlineMs > recHardDeadlineMs) recHardDeadlineMs = recDeadlineMs;
    recLastSpeechAtMs = Date.now();
  }, { instant: true });
  NanaCore.bindFeatherTap($('nana-rec-cancel-btn'), () => {
    if (recStopping) return;
    const gap = Date.now() - recStartedAtMs;
    if (gap < VOICE_REC_GUARD_MS) {
      NanaCore.logUxFriction?.('guard_reject', 'voice_rec_cancel_guard', { gapMs: gap, minGapMs: VOICE_REC_GUARD_MS });
      return;
    }
    if (heardEnoughSpeechToSend() && activeRecorder?.state === 'recording') {
      NanaCore.swallowGhostClick();
      showDiscardQuestion(true);
      return;
    }
    NanaCore.swallowGhostClick();
    logVoiceOutcome('cancelled', 'Nana cancelled');
    cancelNanaVoiceRecording(false);
  }, { instant: true });
  // The short wait stops the second half of a double tap from answering the question
  NanaCore.bindFeatherTap($('nana-rec-discard-yes'), () => {
    if (Date.now() - recDiscardAskedAtMs < 700) return;
    NanaCore.swallowGhostClick();
    logVoiceOutcome('cancelled', 'Nana threw it away');
    cancelNanaVoiceRecording(false);
  }, { instant: true });
  NanaCore.bindFeatherTap($('nana-rec-discard-no'), () => {
    if (Date.now() - recDiscardAskedAtMs < 700) return;
    NanaCore.swallowGhostClick();
    showDiscardQuestion(false);
  }, { instant: true });
  return ov;
}

window.startNanaVoiceRecording = async () => {
  if (role !== 'nana' || settings.voiceMessagingEnabled === false) return;
  if (state.currentState && state.currentState !== 'idle') return;
  if (isAcquiringMic || (activeRecorder && activeRecorder.state === 'recording')) return;

  const mySession = ++recSessionId;
  isAcquiringMic = true;
  recCancelled = false;

  window.closeSeniorKeyboard?.(false);
  pauseActiveChatVoiceMessage();
  window.stopRadioAndSync?.(false);
  hooks.pauseVideo?.('voice_recording');
  window.wakeScreenAndResetDimTimer?.();

  const useNoiseSupp = settings.voiceNoiseSuppression !== false;
  const audioConstraint = useNoiseSupp
    ? { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 }
    : { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 };
  let acquiredStream = null;
  try {
    acquiredStream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraint });
  } catch (err) {
    try {
      acquiredStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (fallbackErr) {
      console.warn('Mic access denied:', fallbackErr);
      acquiredStream = null;
    }
  } finally {
    if (mySession === recSessionId) isAcquiringMic = false;
  }

  if (
    mySession !== recSessionId ||
    recCancelled ||
    $('bulletin-modal')?.style.display !== 'flex' ||
    (state.currentState && state.currentState !== 'idle')
  ) {
    if (acquiredStream) {
      try { acquiredStream.getTracks().forEach(t => t.stop()); } catch (_) {}
    }
    return;
  }

  if (!acquiredStream) {
    NanaCore.logDiagEvent?.('chat', 'voice_failed', 'Microphone unavailable');
    if ($('tg-send-status')) {
      $('tg-send-status').innerText = '⚠️ Microphone unavailable';
      setTimeout(() => { if ($('tg-send-status')) $('tg-send-status').innerText = '🟢 Connected to Family Group'; }, 4000);
    }
    return;
  }
  activeRecStream = acquiredStream;
  try {
    const aTrack = activeRecStream.getAudioTracks?.()[0];
    if (aTrack && typeof aTrack.getSettings === 'function') {
      const ts = aTrack.getSettings();
      console.debug('[NanaVoice] mic requested vs applied:', { requested: audioConstraint, applied: ts });
      NanaCore.logDiagEvent?.('media', 'mic_settings', `req=${useNoiseSupp ? 1 : 0} ns=${ts.noiseSuppression} ec=${ts.echoCancellation} agc=${ts.autoGainControl} sr=${ts.sampleRate || '?'}`);
    }
  } catch (_) {}

  // Prefer native OGG/Opus, then WebM/Opus (remuxed cleanly into seekable OGG/Opus before upload),
  // leaving fragmented Chrome audio/mp4 as last fallback only (e.g. Safari/iOS).
  const mimeCandidates = ['audio/ogg;codecs=opus', 'audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'];
  const chosenMime = mimeCandidates.find(m => window.MediaRecorder?.isTypeSupported?.(m)) || '';
  activeRecChunks = [];
  recCancelled = false;
  recManualDone = false;
  recStopping = false;
  recStopReason = 'unknown';
  recTotalSpeechMs = 0;
  recPeakVoiceRms = 0;
  recRmsSum = 0;
  recRmsCount = 0;
  recLastNoiseFloor = 0;
  recLastSpeechThreshold = 0;
  recLastHoldThreshold = 0;
  recLastTvNoise = false;
  recLastHeardUiMs = 0;
  recVadAvailable = false;
  recFirstSpeechAtMs = 0;
  recPromptStartMs = 0;
  recPromptEndMs = 0;
  recPromptHeard = false;

  let recorder;
  try {
    const recOpts = chosenMime
      ? { mimeType: chosenMime, audioBitsPerSecond: 24000 }
      : { audioBitsPerSecond: 24000 };
    recorder = new MediaRecorder(activeRecStream, recOpts);
  } catch (_) {
    try {
      recorder = chosenMime
        ? new MediaRecorder(activeRecStream, { mimeType: chosenMime })
        : new MediaRecorder(activeRecStream);
    } catch (__) {
      recorder = new MediaRecorder(activeRecStream);
    }
  }
  activeRecorder = recorder;

  const baseSec = Math.max(10, Number(settings.voiceMessageMaxSec) || 45);
  const autoExtendEnabled = settings.voiceAutoExtendEnabled !== false;
  const hardCapSec = autoExtendEnabled
    ? Math.max(baseSec, Number(settings.voiceHardCapSec) || 120)
    : baseSec;
  const noSpeechCancelSec = Math.max(0, Number(settings.voiceNoSpeechCancelSec ?? 15) || 0);
  const noSpeechCancelMs = noSpeechCancelSec * 1000;
  const tvGuardMode = String(settings.voiceTvGuardMode || 'normal').toLowerCase();
  recActiveTvGuardMode = tvGuardMode;

  const ov = ensureVoiceRecordOverlay();
  showDiscardQuestion(false);
  ov.style.display = 'flex';
  const doneBtn = $('nana-rec-done-btn');
  const cancelBtn = $('nana-rec-cancel-btn');
  const moreBtn = $('nana-rec-more-btn');
  const headlineEl = $('nana-rec-headline');
  const cdInitEl = $('nana-rec-countdown');
  const micLblInitEl = $('nana-rec-mic-label');
  const micBarInitEl = $('nana-rec-mic-bar');
  if (headlineEl) {
    headlineEl.textContent = '🎙️ Getting microphone ready…';
    headlineEl.style.color = '#fef08a';
  }
  if (cdInitEl) cdInitEl.textContent = 'Just talk normally to the tablet';
  if (micLblInitEl) {
    micLblInitEl.textContent = 'Starting microphone…';
    micLblInitEl.style.color = '#7dd3fc';
  }
  if (micBarInitEl) {
    micBarInitEl.style.width = '8%';
    micBarInitEl.style.backgroundColor = '#38bdf8';
  }
  if (moreBtn) moreBtn.style.display = autoExtendEnabled ? 'none' : '';
  setVoiceDoneButtonState(false);
  if (doneBtn) doneBtn.disabled = true;
  if (cancelBtn) cancelBtn.disabled = true;

  playVoiceChime();
  await new Promise(r => setTimeout(r, 450));
  if (mySession !== recSessionId || recCancelled || !activeRecStream || activeRecorder !== recorder ||
      (state.currentState && state.currentState !== 'idle') || $('bulletin-modal')?.style.display !== 'flex') {
    if (activeRecorder === recorder) activeRecorder = null;
    ov.style.display = 'none';
    stopRecStreams();
    return;
  }

  recStartedAtMs = Date.now();
  recDeadlineMs = recStartedAtMs + baseSec * 1000;
  recHardDeadlineMs = recStartedAtMs + hardCapSec * 1000;
  clearTimeout(recGuardTimeout);
  recGuardTimeout = setTimeout(() => {
    recGuardTimeout = null;
    if (mySession !== recSessionId || recCancelled) return;
    if (doneBtn) doneBtn.disabled = false;
    if (cancelBtn) cancelBtn.disabled = false;
  }, VOICE_REC_GUARD_MS);

  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) activeRecChunks.push(e.data);
  };
  recorder.onerror = (ev) => {
    console.warn('MediaRecorder error:', ev?.error || ev);
    NanaCore.logDiagEvent?.('err', 'voice_recorder', String(ev?.error?.message || ev?.error?.name || 'encoder error').slice(0, 80));
    cancelNanaVoiceRecording(true);
    showVoiceFeedbackToast('⚠️ Recording stopped', 'Please tap the message box to try again', 'warn', 3800);
  };

  recorder.onstop = async () => {
    const chunks = activeRecChunks.slice();
    activeRecChunks = [];
    const avgRms = recRmsCount > 0 ? Number((recRmsSum / recRmsCount).toFixed(4)) : 0;
    const peakRms = Number(recPeakVoiceRms.toFixed(4));
    const thr = Number(recLastSpeechThreshold.toFixed(4));
    const floor = Number(recLastNoiseFloor.toFixed(4));
    const stopReason = recStopReason || (recManualDone ? 'manual_done' : 'unknown');
    recStopping = false;
    stopRecStreams();
    if (activeRecorder === recorder) activeRecorder = null;
    ov.style.display = 'none';
    if (recCancelled) return;

    const quietStartMs = getQuietStartMs();
    const rawElapsedSec = (Date.now() - recStartedAtMs) / 1000;
    const elapsedSec = Math.round(rawElapsedSec);
    const mimeType = recorder?.mimeType || chosenMime || 'audio/webm';
    const blob = new Blob(chunks, { type: mimeType });

    // Block empty/silent voice notes even if Done was tapped manually
    const noSpeechDetected = recVadAvailable && !heardEnoughSpeechToSend();
    if (rawElapsedSec < 1.5 || blob.size < 1000 || noSpeechDetected) {
      NanaCore.logUxFriction?.('voice_friction', noSpeechDetected ? 'Blocked silent voice recording' : 'Blocked too-short voice recording', {
        elapsedSec: Number(rawElapsedSec.toFixed(1)),
        speechMs: Math.round(recTotalSpeechMs),
        peakRms,
        avgRms,
        threshold: thr,
        noiseFloor: floor,
        stopReason,
        manualDone: !!recManualDone
      });
      logVoiceOutcome('blocked', noSpeechDetected ? 'Blocked: too little speech' : 'Blocked: too short', rawElapsedSec);
      if ($('tg-send-status')) {
        $('tg-send-status').innerText = '🎙️ Didn’t hear your voice — nothing was sent';
        setTimeout(() => { if ($('tg-send-status')) $('tg-send-status').innerText = '🟢 Connected to Family Group'; }, 4500);
      }
      showVoiceFeedbackToast('🎙️ I didn’t hear your voice', 'Nothing was sent — tap Speak to try again', 'warn', 4200);
      return;
    }

    if ($('tg-send-status')) $('tg-send-status').innerText = '📤 Sending voice message...';

    // Immediate in-thread feedback bubble so Nana sees her message is on its way
    $('nana-temp-voice-bubble')?.remove();
    const feedEl = $('bulletin-posts-container');
    let tempBubble = null;
    if (feedEl) {
      tempBubble = document.createElement('div');
      tempBubble.id = 'nana-temp-voice-bubble';
      tempBubble.className = 'tg-bubble out';
      tempBubble.style.cssText = 'opacity:0.92;border-style:dashed;';
      tempBubble.innerHTML = `
        <div class="tg-author">Nana</div>
        <div class="tg-text">🎙️ Sending voice message...</div>
      `;
      feedEl.appendChild(tempBubble);
      feedEl.scrollTop = feedEl.scrollHeight;
    }

    try {
      let uploadBlob = blob;
      let uploadMime = mimeType;
      let uploadDurationSec = elapsedSec;
      if (mimeType.toLowerCase().includes('webm')) {
        try {
          const ab = await blob.arrayBuffer();
          const remuxed = remuxWebmOpusToOgg(ab, quietStartMs);
          if (remuxed && remuxed.bytes?.length > 100) {
            uploadBlob = new Blob([remuxed.bytes], { type: 'audio/ogg' });
            uploadMime = 'audio/ogg';
            uploadDurationSec = remuxed.durationSec || elapsedSec;
          }
        } catch (remuxErr) {
          console.warn('WebM->OGG remux fallback:', remuxErr);
        }
      }

      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(String(reader.result || ''));
        reader.onerror = reject;
        reader.readAsDataURL(uploadBlob);
      });
      const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;

      if (CONFIG?.googleScriptUrl && SERVICE_TOKEN) {
        const abortCtrl = new AbortController();
        const timeoutId = setTimeout(() => abortCtrl.abort(new Error('Voice upload timed out')), 12000);
        try {
          const res = await fetch(CONFIG.googleScriptUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'text/plain' },
            signal: abortCtrl.signal,
            body: JSON.stringify({
              secret: SERVICE_TOKEN,
              portalNode: PORTAL_NODE_ID,
              action: 'nana_voice_reply',
              author: 'Nana',
              audioBase64: base64,
              mimeType: uploadMime,
              durationSec: uploadDurationSec
            })
          });
          const resJson = await res.json().catch(() => null);
          if (!res.ok || (resJson && resJson.ok === false)) {
            throw new Error(resJson?.error || `HTTP ${res.status}`);
          }
          if (role === 'nana') {
            NanaCore.markDiagMeaningfulAction?.();
            NanaCore.logDiagEvent?.(
              'chat',
              'voice_sent',
              `${uploadDurationSec || 0}s voice note [reason=${stopReason} sil=${recActiveSilenceSec}s peak=${peakRms} avg=${avgRms} thr=${thr} floor=${floor} tv=${recActiveTvGuardMode}${recLastTvNoise ? ':cont' : ''}]`,
              { dur: Number(uploadDurationSec || 0) }
            );
          }
        } finally {
          clearTimeout(timeoutId);
        }
      }

      const now = Date.now();
      savedChatScrollTop = null;
      forceScrollBottomNextRender = true;
      await Promise.race([
        push(refs.bulletin, {
          author: 'Nana',
          fromNana: true,
          type: 'voice',
          voiceDurationSec: uploadDurationSec,
          text: `🎙️ Voice Message (${uploadDurationSec}s)`,
          timestamp: now,
          readByNanaAt: now
        }),
        new Promise((_, reject) => setTimeout(() => reject(new Error('Firebase push timed out')), 10000))
      ]);

      if (tempBubble) {
        const textNode = tempBubble.querySelector('.tg-text');
        if (textNode) textNode.textContent = `✅ Sent ✓ (${uploadDurationSec}s)`;
        tempBubble.style.borderStyle = 'solid';
        setTimeout(() => tempBubble?.remove(), 2200);
      }
      if ($('tg-send-status')) {
        $('tg-send-status').innerText = '✅ Sent ✓';
        setTimeout(() => { if ($('tg-send-status')) $('tg-send-status').innerText = '🟢 Connected to Family Group'; }, 3000);
      }
      showVoiceFeedbackToast('✅ Voice Message Sent!', 'Your family can listen to it now', 'ok', 3000);
    } catch (err) {
      console.warn('Voice send failed:', err);
      logVoiceOutcome('failed', `Send failed: ${String(err?.message || err).slice(0, 30)}`, rawElapsedSec);
      tempBubble?.remove();
      if ($('tg-send-status')) {
        $('tg-send-status').innerText = '🎙️ Didn’t catch that — tap to try again';
        setTimeout(() => { if ($('tg-send-status')) $('tg-send-status').innerText = '🟢 Connected to Family Group'; }, 5000);
      }
      showVoiceFeedbackToast('⚠️ Could not send right now', 'Please tap the message box to try again', 'warn', 3800);
    }
  };

  const autoStatusEl = $('nana-rec-auto-status');
  const defaultSilenceSec = NanaCore.VOICE_DEFAULT_SILENCE_SEC ?? 6;
  const autoSilenceSec = Math.max(0, Number(settings.voiceAutoSendSilenceSec ?? defaultSilenceSec) || 0);
  const autoSilenceMs = autoSilenceSec * 1000;
  recActiveSilenceSec = autoSilenceSec;
  let silencePhaseActive = false;

  if (autoStatusEl) {
    delete autoStatusEl.dataset.phase;
    autoStatusEl.innerText = '';
    autoStatusEl.style.color = '#bae6fd';
  }

  let hasSpoken = false;
  let continuousTvNoise = false;
  const needVad = autoSilenceMs > 0 || autoExtendEnabled || noSpeechCancelMs > 0;

  if (!needVad) {
    setVoiceDoneButtonState(true);
  }

  // Wake AudioContext and attach the mic analyser BEFORE starting recording / showing "Ready"
  let vadReady = false;
  if (needVad) {
    try {
      const ctx = NanaCore.audioCtx;
      if (ctx && ctx.state === 'suspended') {
        await Promise.race([
          ctx.resume().catch(() => {}),
          new Promise(r => setTimeout(r, 300))
        ]);
      }
      if (mySession !== recSessionId || recCancelled || !activeRecStream || activeRecorder !== recorder ||
          (state.currentState && state.currentState !== 'idle') || $('bulletin-modal')?.style.display !== 'flex') {
        if (activeRecorder === recorder) activeRecorder = null;
        ov.style.display = 'none';
        stopRecStreams();
        return;
      }
      recMicSource = ctx.createMediaStreamSource(activeRecStream);
      recMicAnalyser = ctx.createAnalyser();
      recMicAnalyser.fftSize = 1024;
      recMicAnalyser.smoothingTimeConstant = 0.25;

      // Voice-band filter (300–3400 Hz) feeds ONLY the detector — recording stays natural
      if (tvGuardMode !== 'off' && typeof ctx.createBiquadFilter === 'function') {
        recMicFilter = ctx.createBiquadFilter();
        recMicFilter.type = 'bandpass';
        recMicFilter.frequency.value = 1100;
        recMicFilter.Q.value = 0.7;
        recMicSource.connect(recMicFilter);
        recMicFilter.connect(recMicAnalyser);
      } else {
        recMicSource.connect(recMicAnalyser);
      }
      recVadAvailable = true;
      vadReady = true;
    } catch (vadErr) {
      console.warn('Voice silence detector unavailable:', vadErr);
      recVadAvailable = false;
      setVoiceDoneButtonState(true);
      if (autoStatusEl) autoStatusEl.innerText = 'Tap ✅ Done — Send';
    }
  }

  if (mySession !== recSessionId || recCancelled || !activeRecStream || activeRecorder !== recorder ||
      (state.currentState && state.currentState !== 'idle') || $('bulletin-modal')?.style.display !== 'flex') {
    if (activeRecorder === recorder) activeRecorder = null;
    ov.style.display = 'none';
    stopRecStreams();
    return;
  }

  try {
    recorder.start(250);
  } catch (err) {
    console.warn('MediaRecorder start failed:', err);
    activeRecorder = null;
    stopRecStreams();
    ov.style.display = 'none';
    if ($('tg-send-status')) {
      $('tg-send-status').innerText = '⚠️ Could not start recording';
      setTimeout(() => { if ($('tg-send-status')) $('tg-send-status').innerText = '🟢 Connected to Family Group'; }, 4000);
    }
    return;
  }

  recStartedAtMs = Date.now();
  recDeadlineMs = recStartedAtMs + baseSec * 1000;
  recHardDeadlineMs = recStartedAtMs + hardCapSec * 1000;
  recLastSpeechAtMs = recStartedAtMs;
  recNoSpeechStartMs = recStartedAtMs;
  if (headlineEl) {
    headlineEl.textContent = '🎙️ READY — SPEAK NOW';
    headlineEl.style.color = '#fef08a';
  }
  if (micLblInitEl) {
    micLblInitEl.textContent = 'Listening…';
    micLblInitEl.style.color = '#7dd3fc';
  }

  if (vadReady) {
    speakRecordingPrompt();
    let firstPromptOver = false;
    try {
      // Float samples: 8-bit ones round a quiet room up to about 0.0055, which raised the bar for soft speech
      const vadBuf = new Float32Array(recMicAnalyser.fftSize);
      const quietRmsWindow = [];
      const activeWindow = [];
      let activeWindowSum = 0;
      let speechStreak = 0;
      let noiseFloor = 0.008;
      let calSamples = 0;
      const floorCap = tvGuardMode === 'off' ? 0.030 : (tvGuardMode === 'strict' ? 0.070 : 0.045);

      recVadInterval = setInterval(() => {
        if (!recMicAnalyser || recorder?.state !== 'recording') return;
        const now = Date.now();
        if (recPrompt || (recPromptEndMs && now - recPromptEndMs < 250)) return;
        if (!firstPromptOver) {
          firstPromptOver = true;
          recNoSpeechStartMs = now;
        }
        recMicAnalyser.getFloatTimeDomainData(vadBuf);
        let sumSq = 0;
        for (let i = 0; i < vadBuf.length; i++) {
          sumSq += vadBuf[i] * vadBuf[i];
        }
        const rms = Math.sqrt(sumSq / vadBuf.length);
        recRmsSum += rms;
        recRmsCount++;
        const elapsedMs = now - recStartedAtMs;

        const calTarget = tvGuardMode === 'off' ? 5 : 8;
        if (calSamples < calTarget) {
          // Cap initial seed at 0.022 and track the lower RMS samples so speaking immediately never poisons the floor
          const cappedRms = Math.min(0.022, rms);
          noiseFloor = calSamples === 0 ? cappedRms : Math.min(noiseFloor, cappedRms);
          calSamples++;
        }

        let speechThreshold;
        if (tvGuardMode === 'off') {
          speechThreshold = Math.max(0.010, Math.min(0.055, noiseFloor * 2.0 + 0.004));
        } else if (tvGuardMode === 'strict') {
          speechThreshold = Math.max(0.018, Math.min(0.140, noiseFloor * 2.2 + 0.012));
        } else {
          speechThreshold = Math.max(0.010, Math.min(0.080, noiseFloor * 1.8 + 0.006));
        }
        const holdThreshold = Math.max(0.009, speechThreshold * 0.65);
        const activeThreshold = hasSpoken ? holdThreshold : speechThreshold;

        recLastNoiseFloor = noiseFloor;
        recLastSpeechThreshold = speechThreshold;
        recLastHoldThreshold = holdThreshold;

        // Only adapt noiseFloor from non-speech frames so continuous talking never raises the floor onto Nana's own voice
        if (rms < activeThreshold) {
          if (tvGuardMode !== 'off') {
            quietRmsWindow.push(rms);
            if (quietRmsWindow.length > 60) quietRmsWindow.shift();
            if (quietRmsWindow.length >= 8) {
              const sorted = quietRmsWindow.slice().sort((a, b) => a - b);
              const p15 = sorted[Math.floor(sorted.length * 0.15)];
              noiseFloor = Math.min(floorCap, noiseFloor * 0.94 + p15 * 0.06);
            }
          }
          noiseFloor = Math.min(floorCap, noiseFloor * 0.96 + rms * 0.04);
        }

        if (elapsedMs >= 500) {
          const isAct = rms >= speechThreshold ? 1 : 0;
          activeWindow.push(isAct);
          activeWindowSum += isAct;
          if (activeWindow.length > 100) {
            activeWindowSum -= activeWindow.shift();
          }
          const dutyCycle = activeWindow.length >= 60 ? (activeWindowSum / activeWindow.length) : 0;
          continuousTvNoise = noiseFloor >= 0.030 && (
            (tvGuardMode === 'normal' && dutyCycle > 0.88) ||
            (tvGuardMode === 'strict' && dutyCycle > 0.80)
          );
          recLastTvNoise = continuousTvNoise;
        }

        // Ignore first 450ms so the start chime never triggers speech detection
        if (elapsedMs >= 450 && rms > recPeakVoiceRms) recPeakVoiceRms = rms;
        if (elapsedMs >= 450 && rms >= activeThreshold) {
          speechStreak++;
          if (hasSpoken || speechStreak >= 2) {
            if (silencePhaseActive) {
              console.debug('[NanaVoice] silence reset (speech resumed)', { elapsedMs, rms: Number(rms.toFixed(3)), thr: Number(activeThreshold.toFixed(3)) });
              silencePhaseActive = false;
            }
            if (!hasSpoken) recFirstSpeechAtMs = now;
            hasSpoken = true;
            recLastSpeechAtMs = now;
            recLastHeardUiMs = now;
            recTotalSpeechMs += 100;
          }
        } else {
          speechStreak = 0;
        }

        const voiceReadyNow = heardEnoughSpeechToSend();
        if (voiceReadyNow && $('nana-rec-done-btn')?.dataset.voiceReady !== '1') {
          setVoiceDoneButtonState(true);
          // Her time starts when she does, not when the screen opened
          recDeadlineMs = now + baseSec * 1000;
          recHardDeadlineMs = now + hardCapSec * 1000;
        }

        const micBarEl = $('nana-rec-mic-bar');
        const micLblEl = $('nana-rec-mic-label');
        const hlEl = $('nana-rec-headline');
        const activelyHearing = (now - recLastHeardUiMs) < 1800 && hasSpoken;
        if (micBarEl) {
          const pct = Math.max(8, Math.min(100, Math.round(rms * 700)));
          micBarEl.style.width = `${pct}%`;
          micBarEl.style.backgroundColor = (pct >= 18 || activelyHearing) ? '#4ade80' : '#38bdf8';
        }
        if (micLblEl) {
          if (activelyHearing) {
            micLblEl.textContent = '✅ Voice picked up';
            micLblEl.style.color = '#4ade80';
          } else if (hasSpoken) {
            micLblEl.textContent = 'Listening…';
            micLblEl.style.color = '#bbf7d0';
          } else {
            micLblEl.textContent = 'Waiting for your voice…';
            micLblEl.style.color = '#7dd3fc';
          }
        }

        const noSpeechElapsedMs = Math.max(0, now - (recNoSpeechStartMs || recStartedAtMs));
        const quietSincePromptMs = now - (recPromptEndMs || recNoSpeechStartMs);
        if (!hasSpoken && speechStreak === 0 && !recDiscardAskedAtMs && quietSincePromptMs >= 7000 &&
            (noSpeechCancelMs === 0 || (noSpeechCancelMs - noSpeechElapsedMs > 5000))) speakRecordingPrompt();
        if (!hasSpoken && noSpeechCancelMs > 0 && noSpeechElapsedMs >= noSpeechCancelMs && quietSincePromptMs >= 2500) {
          NanaCore.logUxFriction?.('voice_friction', `No voice heard after ${noSpeechCancelSec}s (auto-cancelled)`, {
            elapsedSec: Math.round(noSpeechElapsedMs / 1000),
            peakRms: Number(recPeakVoiceRms.toFixed(3))
          });
          logVoiceOutcome('unheard', 'No voice heard');
          cancelNanaVoiceRecording(true);
          if ($('tg-send-status')) {
            $('tg-send-status').innerText = '🎙️ Didn’t hear your voice — nothing was sent';
            setTimeout(() => { if ($('tg-send-status')) $('tg-send-status').innerText = '🟢 Connected to Family Group'; }, 4000);
          }
          showVoiceFeedbackToast('🎙️ I didn’t hear your voice', 'Nothing was sent — tap the message box to try again', 'warn', 4200);
          return;
        }

        if (hasSpoken && !voiceReadyNow && now - recLastSpeechAtMs >= 3000) {
          // Only a knock or a tap, not her voice: go back to waiting for her
          hasSpoken = false;
          recFirstSpeechAtMs = 0;
          recTotalSpeechMs = 0;
          recPeakVoiceRms = 0;
        }

        if (hasSpoken && voiceReadyNow && autoSilenceMs > 0) {
          const silentForMs = Math.max(0, now - recLastSpeechAtMs);
          const calmNoticeThresholdMs = Math.max(2400, Math.round(autoSilenceMs * 0.55));
          const secsLeft = Math.max(1, Math.ceil((autoSilenceMs - silentForMs) / 1000));
          if (silentForMs >= calmNoticeThresholdMs) {
            if (!silencePhaseActive) {
              silencePhaseActive = true;
              console.debug('[NanaVoice] silence countdown started', { silentForMs, autoSilenceSec });
            }
            if (hlEl) {
              hlEl.textContent = `⏳ Sending in ${secsLeft}s…`;
              hlEl.style.color = '#fef08a';
            }
            if (autoStatusEl) {
              autoStatusEl.dataset.phase = 'sending';
              autoStatusEl.innerText = '';
            }
          } else {
            if (hlEl) {
              hlEl.textContent = activelyHearing ? '✅ Hearing you!' : '🎙️ Listening…';
              hlEl.style.color = '#4ade80';
            }
            if (autoStatusEl && autoStatusEl.dataset.phase !== 'listening') {
              autoStatusEl.dataset.phase = 'listening';
              autoStatusEl.innerText = '';
            }
          }
          if (silentForMs >= autoSilenceMs && recorder?.state === 'recording') {
            console.debug('[NanaVoice] silence auto-send triggered', { silentForMs, autoSilenceSec, totalSpeechMs: Math.round(recTotalSpeechMs), rms: Number(rms.toFixed(4)), peak: Number(recPeakVoiceRms.toFixed(4)), thr: Number(recLastSpeechThreshold.toFixed(4)), floor: Number(recLastNoiseFloor.toFixed(4)) });
            NanaCore.logDiagEvent?.('media', 'voice_silence_send', `auto-send after ${autoSilenceSec}s silence (rms=${rms.toFixed(4)} peak=${recPeakVoiceRms.toFixed(4)} thr=${recLastSpeechThreshold.toFixed(4)} floor=${recLastNoiseFloor.toFixed(4)})`, { dur: Math.round(recTotalSpeechMs / 1000) });
            requestStopActiveRecorder(recorder, 'silence_timeout', 0);
          }
        } else if (hlEl) {
          if (hasSpoken) {
            hlEl.textContent = activelyHearing ? '✅ Hearing you!' : '🎙️ Listening…';
            hlEl.style.color = '#4ade80';
          } else {
            hlEl.textContent = '🎙️ Speak now';
            hlEl.style.color = '#fef08a';
          }
        }
      }, 100);
    } catch (vadErr) {
      console.warn('Voice silence detector unavailable:', vadErr);
      recVadAvailable = false;
      setVoiceDoneButtonState(true);
      if (autoStatusEl) autoStatusEl.innerText = 'Tap ✅ Done — Send';
    }
  }

  let lastRecWakeMs = Date.now();
  recTimerInterval = setInterval(() => {
    const now = Date.now();
    if (now - lastRecWakeMs >= 15000) {
      lastRecWakeMs = now;
      window.wakeScreenAndResetDimTimer?.();
    }
    if (recDiscardAskedAtMs) {
      // Nothing is sent or timed out while the question is up; with no answer, her message is kept
      recLastSpeechAtMs = now;
      recDeadlineMs += 250;
      recHardDeadlineMs += 250;
      if (now - recDiscardAskedAtMs > 20000) showDiscardQuestion(false);
      return;
    }
    let remMs = Math.max(0, recDeadlineMs - now);
    const hardRemMs = Math.max(0, recHardDeadlineMs - now);

    // Smart auto-extend: if Nana is still talking near the deadline, add +15s up to hard cap
    const extendRecencyMs = Math.max(4000, autoSilenceMs);
    if (autoExtendEnabled && hasSpoken && !continuousTvNoise && remMs <= 5000 &&
        (now - recLastSpeechAtMs) < extendRecencyMs && recDeadlineMs < recHardDeadlineMs) {
      recDeadlineMs = Math.min(recHardDeadlineMs, recDeadlineMs + 15000);
      remMs = Math.max(0, recDeadlineMs - now);
    }

    const remSec = Math.ceil(remMs / 1000);
    const totalMs = Math.max(1000, recDeadlineMs - recStartedAtMs);
    const cdEl = $('nana-rec-countdown');
    const progEl = $('nana-rec-progress');

    if (autoExtendEnabled && hardRemMs > 15000 && !continuousTvNoise) {
      if (cdEl) cdEl.innerText = '';
      if (progEl) {
        const usedPct = Math.min(100, ((now - recStartedAtMs) / Math.max(1000, recHardDeadlineMs - recStartedAtMs)) * 100);
        progEl.style.width = `${Math.max(8, 100 - usedPct)}%`;
        progEl.style.background = '#22c55e';
      }
    } else {
      if (cdEl) cdEl.innerText = remSec <= 10 ? `⏳ Finishing soon (${remSec}s)` : '';
      if (progEl) {
        progEl.style.width = `${Math.max(0, Math.min(100, (remMs / totalMs) * 100))}%`;
        progEl.style.background = remSec <= 10 ? '#f59e0b' : '#22c55e';
      }
    }

    if (remMs <= 0 && recorder?.state === 'recording') {
      // Natural-pause grace (up to 5s past hard cap) so she isn't cut off mid-word
      const inPauseGrace = autoExtendEnabled && hasSpoken && !continuousTvNoise &&
                           (now - recLastSpeechAtMs) < 1200 && (now - recHardDeadlineMs) < 5000;
      if (!inPauseGrace) {
        const stopReason = now >= recHardDeadlineMs ? 'hard_cap' : 'base_deadline';
        requestStopActiveRecorder(recorder, stopReason, 0);
      }
    }
  }, 250);

  recCallWatchInterval = setInterval(() => {
    if (state.currentState && state.currentState !== 'idle') {
      logVoiceOutcome('cancelled', 'Interrupted by a call');
      cancelNanaVoiceRecording(true);
    }
  }, 500);
};

let chooserOpenedAtMs = 0;
const REPLY_CHOOSER_GUARD_MS = 500; // The second half of a double tap mustn't pick an answer

function ensureReplyChooserOverlay() {
  if ($('nana-reply-chooser-overlay')) return $('nana-reply-chooser-overlay');
  const ov = document.createElement('div');
  ov.id = 'nana-reply-chooser-overlay';
  // The buttons fill the screen, and only Back closes it: a stray tap used to close it and make Nana start again
  ov.style.cssText = 'display:none;position:fixed;inset:0;z-index:9997;background:rgba(2,6,23,0.97);flex-direction:column;padding:72px 16px 16px 16px;text-align:center;gap:14px;';
  ov.innerHTML = `
    <div style="display:flex;align-items:center;gap:16px;">
      <button type="button" id="nana-chooser-back-btn" style="padding:14px 22px;border-radius:16px;border:2px solid #475569;background:#0f172a;color:#cbd5e1;font-size:1.25rem;font-weight:800;cursor:pointer;">⬅️ Back to Messages</button>
      <div style="flex:1;font-size:clamp(1.4rem,3.4vw,2.2rem);font-weight:900;color:#fef08a;">💬 How would you like to reply?</div>
    </div>
    <button type="button" id="nana-chooser-speak-btn" style="flex:1;width:100%;border-radius:26px;border:4px solid #fef08a;background:linear-gradient(135deg,#065f46,#059669);color:#fff;font-size:clamp(2rem,5vw,3.2rem);font-weight:900;cursor:pointer;">
      🎙️ Speak a message
      <span style="display:block;font-size:clamp(1.1rem,2.2vw,1.5rem);font-weight:700;color:#d1fae5;margin-top:8px;">Tap once, then just talk</span>
    </button>
    <button type="button" id="nana-chooser-type-btn" style="flex:1;width:100%;border-radius:26px;border:4px solid #93c5fd;background:#1e3a5f;color:#fff;font-size:clamp(2rem,5vw,3.2rem);font-weight:900;cursor:pointer;">
      ⌨️ Type a message
    </button>
  `;
  document.body.appendChild(ov);

  NanaCore.bindFeatherTap($('nana-chooser-speak-btn'), () => {
    const gap = Date.now() - chooserOpenedAtMs;
    if (gap < REPLY_CHOOSER_GUARD_MS) {
      NanaCore.logUxFriction?.('guard_reject', 'reply_chooser_guard', { target: 'speak', gapMs: gap, minGapMs: REPLY_CHOOSER_GUARD_MS });
      return;
    }
    NanaCore.swallowGhostClick();
    window.closeReplyChooser();
    window.startNanaVoiceRecording();
  }, { instant: true });
  NanaCore.bindFeatherTap($('nana-chooser-type-btn'), () => {
    const gap = Date.now() - chooserOpenedAtMs;
    if (gap < REPLY_CHOOSER_GUARD_MS) {
      NanaCore.logUxFriction?.('guard_reject', 'reply_chooser_guard', { target: 'type', gapMs: gap, minGapMs: REPLY_CHOOSER_GUARD_MS });
      return;
    }
    NanaCore.swallowGhostClick();
    window.openActualSeniorKeyboard();
  }, { instant: true });
  NanaCore.bindFeatherTap($('nana-chooser-back-btn'), () => {
    const gap = Date.now() - chooserOpenedAtMs;
    if (gap < REPLY_CHOOSER_GUARD_MS) {
      NanaCore.logUxFriction?.('guard_reject', 'reply_chooser_guard', { target: 'back', gapMs: gap, minGapMs: REPLY_CHOOSER_GUARD_MS });
      return;
    }
    NanaCore.swallowGhostClick();
    window.closeReplyChooser();
  }, { instant: true });
  return ov;
}

window.openReplyChooser = () => {
  if (role !== 'nana' || settings.voiceMessagingEnabled === false) return;
  chooserOpenedAtMs = Date.now();
  const ov = ensureReplyChooserOverlay();
  ov.style.display = 'flex';
  window.wakeScreenAndResetDimTimer?.();
};

window.closeReplyChooser = () => {
  const ov = $('nana-reply-chooser-overlay');
  if (ov) ov.style.display = 'none';
};

function ensureVoiceMessagingUI() {
  if (role !== 'nana') return;
  $('nana-voice-coax-banner')?.remove();
  $('nana-kb-voice-coax-btn')?.remove();
  if (settings.voiceMessagingEnabled === false) window.closeReplyChooser?.();
}

if (role === 'nana') {
  renderSeniorKeyboardLayout();
  ensureVoiceMessagingUI();
}

// --- 6. TELEGRAM GROUP INLINE VIDEO PLAYBACK IN FAMILY CHAT ---
const chatVideoBlobCache = new Map();
const chatVideoInFlight = new Map();
let activeInlineChatVideoEl = null;
let chatVideoCallWatchInterval = null;
let lastChatVideoWakeMs = 0;
let chatVideoPlayReqId = 0;
let localFamilyChatVideoVol = 80;

NanaCore.isChatVideoActivelyPlaying = () => {
  const cpbVid = $('cpb-vid');
  const cpbOv = $('chat-photo-browser-overlay');
  if (cpbOv && cpbOv.style.display === 'flex' && cpbVid && !cpbVid.paused && !cpbVid.ended) return true;
  return !!(activeInlineChatVideoEl && !activeInlineChatVideoEl.paused && !activeInlineChatVideoEl.ended);
};

if (role === 'nana') {
  hooks.onPowerModeChanged.push((_isLP, _lvl, videoBlocked) => {
    if (videoBlocked) window.closeChatVideoOverlay?.();
    if ($('bulletin-modal')?.style.display === 'flex') renderBulletinFeed(false);
  });
}

function isVideoChatItem(item) {
  return !!(item && (item.videoFileId || item.type === 'video'));
}

function syncChatVideoVolume() {
  const rawVol = role === 'nana' ? (Number(settings.videoVolume) || 80) : localFamilyChatVideoVol;
  const vol = Math.max(10, Math.min(100, rawVol));
  const scaled = Math.min(1.0, Math.max(0.1, vol / 100));
  if (activeInlineChatVideoEl) activeInlineChatVideoEl.volume = scaled;
  document.querySelectorAll('.nana-chat-inline-video').forEach(v => { v.volume = scaled; });
}

window.stepChatVideoVolume = (delta) => {
  if (role === 'nana') {
    window.adjustNanaVideoVolume?.(delta);
    return;
  }
  localFamilyChatVideoVol = Math.max(10, Math.min(100, localFamilyChatVideoVol + (Number(delta) || 0)));
  syncChatVideoVolume();
};

function findChatVideoCardEl(msgKey) {
  return Array.from(document.querySelectorAll('.nana-chat-video-card')).find(el => el.dataset.vidKey === msgKey) || null;
}

function stopActiveInlineChatVideo(resetTime = false) {
  clearInterval(chatVideoCallWatchInterval);
  chatVideoCallWatchInterval = null;
  if (activeInlineChatVideoEl) {
    const vid = activeInlineChatVideoEl;
    activeInlineChatVideoEl = null;
    try { vid.pause(); } catch (_) {}
    if (resetTime) {
      try { vid.currentTime = 0; } catch (_) {}
    }
    const stage = vid.closest('.nana-chat-video-stage');
    if (stage) stage.classList.remove('is-playing');
  }
}

window.closeChatVideoOverlay = () => {
  chatVideoPlayReqId++;
  stopActiveInlineChatVideo(false);
  window.wakeScreenAndResetDimTimer?.();
};

async function fetchChatVideoBlobUrl(fileId) {
  if (!fileId) return null;
  const cached = chatVideoBlobCache.get(fileId);
  if (cached) return cached;
  if (chatVideoInFlight.has(fileId)) return chatVideoInFlight.get(fileId);

  const p = (async () => {
    const proxyUrl = `${CONFIG.googleScriptUrl}?action=get_media&fileId=${encodeURIComponent(fileId)}&secret=${encodeURIComponent(SERVICE_TOKEN)}`;
    const res = await fetch(proxyUrl);
    const data = await res.json();
    if (!data?.ok) {
      const err = new Error(data?.tooLarge
        ? '⚠️ Video too large (>20 MB) — ask family to send a shorter clip'
        : `⚠️ ${data?.error || 'Could not load video'}`);
      err.userMessage = err.message;
      throw err;
    }
    let src = null;
    if (data.base64) {
      const bin = atob(data.base64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      src = URL.createObjectURL(new Blob([bytes], { type: data.mimeType || 'video/mp4' }));
    } else {
      src = data.dataUrl;
    }
    if (!src) throw new Error('⚠️ Could not load video');
    setBoundedBlobCache(chatVideoBlobCache, fileId, src, 5);
    return src;
  })().finally(() => {
    chatVideoInFlight.delete(fileId);
  });

  chatVideoInFlight.set(fileId, p);
  return p;
}

function bindChatVideoCardHandlers(rootEl, msgKey) {
  if (!rootEl) return;
  const stage = rootEl.querySelector('.nana-chat-video-stage');
  const vid = rootEl.querySelector('.nana-chat-inline-video');
  const item = state.bulletinSnap[msgKey];
  if (vid && item?.videoFileId) {
    const cachedSrc = chatVideoBlobCache.get(item.videoFileId);
    if (cachedSrc && vid.src !== cachedSrc) {
      vid.src = cachedSrc;
    }
  }
  if (stage) {
    NanaCore.bindFeatherTap(stage, () => window.toggleChatVideoMessage(msgKey), { instant: false, maxMovePx: 32 });
  }
}

function buildChatVideoCardHtml(msgKey, item) {
  const durLabel = fmtVoiceDur(item.videoDurationSec);
  const tooBig = Number(item.videoFileSize || 0) > 20 * 1024 * 1024;
  if (tooBig) {
    return `<div class="nana-chat-video-card" data-vid-key="${esc(msgKey)}" style="margin:8px 0;padding:12px;border-radius:14px;border:2px solid #f87171;background:#1e293b;color:#fca5a5;font-size:1.05rem;font-weight:800;">
      📹 Video is too large to play here (&gt;20 MB) — ask family to send a shorter clip
    </div>`;
  }
  if (role === 'nana' && NanaCore.isVideoBlockedByLowPower?.()) {
    const lpMsg = state.isTabletUnplugged
      ? '🔌 Plug in the tablet charger to watch this family video'
      : '🔋 Low Power Mode is active — video playback paused';
    return `<div class="nana-chat-video-card" data-vid-key="${esc(msgKey)}" style="margin:8px 0;padding:14px;border-radius:16px;border:2px solid #fbbf24;background:#1e293b;color:#fde68a;font-size:1.15rem;font-weight:800;">
      ${lpMsg}${durLabel ? ` (${esc(durLabel)})` : ''}
    </div>`;
  }
  const poster = resolveChatPhotoUrl(item) || '';
  const posterAttr = poster ? ` poster="${esc(poster)}"` : '';
  const durSuffix = durLabel ? ` (${esc(durLabel)})` : '';
  return `<div class="nana-chat-video-card" data-vid-key="${esc(msgKey)}" style="margin:8px 0;">
    <div class="nana-chat-video-stage" data-vid-action="play">
      <video class="nana-chat-inline-video" playsinline preload="metadata"${posterAttr}></video>
      <div class="nana-chat-video-tap-overlay">
        <div class="nana-chat-video-play-badge">▶️</div>
        <div class="nana-chat-video-hint-label">Tap video to play${durSuffix}</div>
      </div>
    </div>
    <div class="nana-chat-video-status" style="margin-top:4px;font-size:0.95rem;color:#cbd5e1;font-weight:700;"></div>
  </div>`;
}

window.toggleChatVideoMessage = async (msgKey) => {
  const item = state.bulletinSnap[msgKey];
  const card = findChatVideoCardEl(msgKey);
  if (!item || !card) return;
  const stage = card.querySelector('.nana-chat-video-stage');
  const vid = card.querySelector('.nana-chat-inline-video');
  const hintEl = card.querySelector('.nana-chat-video-hint-label');
  const statusEl = card.querySelector('.nana-chat-video-status');
  if (!stage || !vid) return;

  if (role === 'nana' && NanaCore.isVideoBlockedByLowPower?.()) {
    if (statusEl) statusEl.textContent = state.isTabletUnplugged ? '🔌 Low Power Mode — plug in charger to watch videos' : '🔋 Low Power Mode is active';
    if (!NanaCore.isCurrentlyInNightWindow?.()) {
      NanaCore.speakMsg?.(state.isTabletUnplugged ? 'Please plug in the tablet charger to watch videos.' : 'Low power mode is active.');
    }
    return;
  }

  // If this inline video is currently playing, tapping pauses it
  if (activeInlineChatVideoEl === vid && !vid.paused && !vid.ended) {
    stopActiveInlineChatVideo(false);
    if (hintEl) hintEl.textContent = 'Tap video to continue';
    return;
  }

  const reqId = ++chatVideoPlayReqId;
  stopActiveInlineChatVideo(false);
  pauseActiveChatVoiceMessage?.();
  window.stopRadioAndSync?.(false);
  hooks.pauseVideo?.('chat_video');
  window.wakeScreenAndResetDimTimer?.();

  try {
    let src = chatVideoBlobCache.get(item.videoFileId);
    if (!src) {
      if (hintEl) hintEl.textContent = '⏳ Loading video...';
      if (statusEl) statusEl.textContent = '⏳ Loading video...';
      src = await fetchChatVideoBlobUrl(item.videoFileId);
    }

    if (reqId !== chatVideoPlayReqId || !vid.isConnected || $('bulletin-modal')?.style.display !== 'flex' || (state.currentState && state.currentState !== 'idle')) {
      if (statusEl) statusEl.textContent = '';
      return;
    }
    if (role === 'nana' && NanaCore.isVideoBlockedByLowPower?.()) return;

    if (statusEl) statusEl.textContent = '';
    vid.loop = false;
    if (vid.src !== src) {
      vid.src = src;
    }
    if (vid.ended || (vid.duration && vid.currentTime >= vid.duration - 0.15)) {
      try { vid.currentTime = 0; } catch (_) {}
    }

    activeInlineChatVideoEl = vid;
    syncChatVideoVolume();

    vid.onplay = () => {
      stage.classList.add('is-playing');
      syncChatVideoVolume();
      window.wakeScreenAndResetDimTimer?.();
      if (role === 'nana' && !item.watchedByNanaAt) {
        const now = Date.now();
        item.watchedByNanaAt = now;
        item.readByNanaAt = item.readByNanaAt || now;
        syncUnreadMarkersInPlace();
        update(ref(db, `${basePath}/bulletin/${msgKey}`), {
          watchedByNanaAt: now,
          readByNanaAt: item.readByNanaAt
        }).catch(() => {});
      }
    };

    vid.onpause = () => {
      stage.classList.remove('is-playing');
      if (activeInlineChatVideoEl === vid) activeInlineChatVideoEl = null;
    };

    vid.ontimeupdate = () => {
      const now = Date.now();
      if (now - lastChatVideoWakeMs >= 5000) {
        lastChatVideoWakeMs = now;
        window.wakeScreenAndResetDimTimer?.();
      }
    };

    vid.onended = () => {
      stage.classList.remove('is-playing');
      if (activeInlineChatVideoEl === vid) activeInlineChatVideoEl = null;
      clearInterval(chatVideoCallWatchInterval);
      chatVideoCallWatchInterval = null;
      try { vid.currentTime = 0; } catch (_) {}
      if (hintEl) hintEl.textContent = '▶️ Tap to watch again';
    };

    clearInterval(chatVideoCallWatchInterval);
    chatVideoCallWatchInterval = setInterval(() => {
      if ((state.currentState && state.currentState !== 'idle') || (role === 'nana' && NanaCore.isVideoBlockedByLowPower?.())) {
        window.closeChatVideoOverlay();
      }
    }, 500);

    await vid.play();
  } catch (err) {
    if (reqId !== chatVideoPlayReqId) return;
    console.warn('Chat video load failed:', err);
    if (activeInlineChatVideoEl === vid) activeInlineChatVideoEl = null;
    stage.classList.remove('is-playing');
    if (hintEl) hintEl.textContent = 'Tap video to try again';
    if (statusEl) statusEl.textContent = err?.userMessage || '⚠️ Could not load video';
  }
};

// --- 7. PLUGGED-IN FAMILY PHOTO FRAME SCREENSAVER & GOOGLE PHOTOS ALBUMS (BURN-IN SAFE) ---
let screensaverSlideTimer = null;
let screensaverGuardInterval = null;
let screensaverFadeTimer = null;
let activeScreensaverIntervalMs = 0;
let activeScreensaverModeSig = '';
let screensaverPhotos = [];
let screensaverIndex = 0;
let screensaverDriftToggle = false;
let lastGoogleAlbumSyncAttemptMs = 0;
let googleAlbumSyncInFlight = false;
const SS_ALIGNS = ['align-left', 'align-center', 'align-right'];

function setGoogleAlbumStatusMsg(msg, color = '#38bdf8', autoHideMs = 6000) {
  const el = $('fam-galbum-status');
  if (!el) return;
  clearTimeout(setGoogleAlbumStatusMsg._t);
  if (!msg) {
    el.style.display = 'none';
    el.textContent = '';
    return;
  }
  el.textContent = msg;
  el.style.color = color;
  el.style.display = 'block';
  if (autoHideMs > 0) {
    setGoogleAlbumStatusMsg._t = setTimeout(() => {
      if (el) el.style.display = 'none';
    }, autoHideMs);
  }
}

function getNormalizedGoogleAlbumsList() {
  return Object.entries(state.googleAlbumsSnap || {})
    .map(([key, rec]) => ({ key, ...(rec || {}) }))
    .filter(item => item && typeof item === 'object' && item.url)
    .sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
}

async function refreshGoogleAlbumsIfStale(force = false, targetAlbumId = null) {
  if (!CONFIG?.googleScriptUrl || !SERVICE_TOKEN || googleAlbumSyncInFlight) return null;
  const albums = getNormalizedGoogleAlbumsList();
  const enabledAlbums = albums.filter(a => a.enabled !== false);
  if (!force && !targetAlbumId) {
    if (!enabledAlbums.length || settings.photoScreensaverSource === 'chat_only') return null;
    const now = Date.now();
    const minRetryGapMs = 10 * 60 * 1000;
    if (now - lastGoogleAlbumSyncAttemptMs < minRetryGapMs) return null;
    const staleLimitMs = 3 * 3600 * 1000;
    const hasStale = enabledAlbums.some(a =>
      !Array.isArray(a.photos) || !a.photos.length || (now - Number(a.lastSyncedAt || 0) > staleLimitMs)
    );
    if (!hasStale) return null;
  }

  googleAlbumSyncInFlight = true;
  lastGoogleAlbumSyncAttemptMs = Date.now();
  try {
    const res = await fetch(CONFIG.googleScriptUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        secret: SERVICE_TOKEN,
        portalNode: PORTAL_NODE_ID,
        action: 'sync_google_albums',
        albumId: targetAlbumId || null,
        force: !!force
      })
    });
    return await res.json().catch(() => null);
  } catch (err) {
    console.warn('Google Photos album sync failed:', err);
    return null;
  } finally {
    googleAlbumSyncInFlight = false;
  }
}

window.syncGooglePhotosAlbumsNow = async (manual = true) => {
  if (role !== 'family') return;
  const albums = getNormalizedGoogleAlbumsList();
  if (!albums.length) {
    if (manual) setGoogleAlbumStatusMsg('Paste a Google Photos shared album link above first.', '#fbbf24', 4500);
    return;
  }
  const btn = $('fam-galbum-sync-btn');
  if (btn) btn.disabled = true;
  setGoogleAlbumStatusMsg('⏳ Syncing Google Photos albums...', '#facc15', 0);
  try {
    const data = await refreshGoogleAlbumsIfStale(true, null);
    if (data?.ok) {
      setGoogleAlbumStatusMsg(`✅ Albums synced (${data.totalPhotos ?? 0} active photos ready)`, '#4ade80', 5000);
    } else {
      setGoogleAlbumStatusMsg(`⚠️ ${data?.error || 'Could not sync albums — check Apps Script deployment'}`, '#f87171', 6500);
    }
  } finally {
    if (btn) btn.disabled = false;
  }
};

window.addGooglePhotosAlbum = async () => {
  if (role !== 'family') return;
  const urlInp = $('fam-galbum-url');
  const titleInp = $('fam-galbum-title');
  const addBtn = $('fam-galbum-add-btn');
  const rawUrl = String(urlInp?.value || '').trim();
  const customTitle = String(titleInp?.value || '').trim();

  if (!rawUrl) {
    setGoogleAlbumStatusMsg('Please paste a Google Photos shared link (https://photos.app.goo.gl/...).', '#fbbf24', 5000);
    return;
  }
  if (!/^https:\/\/(photos\.app\.goo\.gl\/[A-Za-z0-9_-]+|photos\.google\.com\/share\/[A-Za-z0-9_-]+)/i.test(rawUrl)) {
    setGoogleAlbumStatusMsg('⚠️ Link must start with https://photos.app.goo.gl/... or https://photos.google.com/share/...', '#f87171', 6500);
    return;
  }

  if (addBtn) addBtn.disabled = true;
  setGoogleAlbumStatusMsg('⏳ Fetching photos from Google Photos album...', '#facc15', 0);
  const addedBy = NanaCore.activeFamilyMember?.name || activeFamilyMember?.name || 'Family';

  try {
    const res = await fetch(CONFIG.googleScriptUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        secret: SERVICE_TOKEN,
        portalNode: PORTAL_NODE_ID,
        action: 'add_google_album',
        url: rawUrl,
        customTitle,
        addedBy
      })
    });
    const data = await res.json().catch(() => null);
    if (!data?.ok) {
      const errMsg = data?.error === 'Unknown action'
        ? 'Please deploy the latest gscript.txt in Google Apps Script (Deploy → Manage deployments → New version).'
        : (data?.error || 'Could not load that Google Photos album.');
      setGoogleAlbumStatusMsg(`⚠️ ${errMsg}`, '#f87171', 8000);
      return;
    }
    if (urlInp) urlInp.value = '';
    if (titleInp) titleInp.value = '';
    setGoogleAlbumStatusMsg(`✅ "${data.title || 'Album'}" linked (${data.photoCount || 0} photos)!`, '#4ade80', 6000);
  } catch (err) {
    console.warn('Could not add Google Photos album:', err);
    setGoogleAlbumStatusMsg('⚠️ Network error reaching Apps Script gateway.', '#f87171', 6500);
  } finally {
    if (addBtn) addBtn.disabled = false;
  }
};

window.toggleGooglePhotosAlbumEnabled = async (albumKey) => {
  if (role !== 'family' || !albumKey) return;
  const rec = state.googleAlbumsSnap?.[albumKey];
  if (!rec) return;
  const nextEnabled = rec.enabled === false;
  try {
    await update(ref(db, `${basePath}/googleAlbums/${albumKey}`), {
      enabled: nextEnabled,
      updatedAt: Date.now()
    });
    if (nextEnabled) refreshGoogleAlbumsIfStale(false, albumKey);
  } catch (err) {
    console.warn('Could not toggle Google Photos album:', err);
  }
};

window.renameGooglePhotosAlbum = async (albumKey) => {
  if (role !== 'family' || !albumKey) return;
  const rec = state.googleAlbumsSnap?.[albumKey];
  if (!rec) return;
  const current = String(rec.customTitle || rec.title || '');
  const next = prompt('Album name shown on Nana’s screensaver (leave blank to use Google Photos album title):', current);
  if (next === null) return;
  const trimmed = next.trim().slice(0, 60);
  const fallbackTitle = String(rec.fetchedTitle || 'Family Album').trim() || 'Family Album';
  try {
    await update(ref(db, `${basePath}/googleAlbums/${albumKey}`), {
      customTitle: trimmed,
      title: trimmed || fallbackTitle,
      updatedAt: Date.now()
    });
  } catch (err) {
    console.warn('Could not rename Google Photos album:', err);
  }
};

window.removeGooglePhotosAlbum = async (albumKey) => {
  if (role !== 'family' || !albumKey) return;
  const rec = state.googleAlbumsSnap?.[albumKey];
  const label = rec?.title || 'this Google Photos album';
  if (!confirm(`Remove "${label}" from Nana's screensaver?`)) return;
  try {
    await remove(ref(db, `${basePath}/googleAlbums/${albumKey}`));
  } catch (err) {
    console.warn('Could not remove Google Photos album:', err);
  }
};

function renderGooglePhotosAlbumsManager() {
  if (role !== 'family') return;
  const box = $('fam-galbums-list-box');
  const countLbl = $('fam-galbums-count-lbl');
  if (!box) return;

  const albums = getNormalizedGoogleAlbumsList();
  const activeAlbums = albums.filter(a => a.enabled !== false);
  const activePhotoCount = activeAlbums.reduce((sum, a) => sum + (Array.isArray(a.photos) ? a.photos.length : (Number(a.photoCount) || 0)), 0);

  if (countLbl) {
    countLbl.textContent = albums.length
      ? `${activeAlbums.length}/${albums.length} active • ${activePhotoCount} photos`
      : 'None linked';
  }

  box.innerHTML = '';
  if (!albums.length) {
    box.innerHTML = `<div style="color:#94a3b8;font-size:0.84rem;padding:6px;">No Google Photos albums linked yet. Paste a shared album link above to include it in Nana's screensaver!</div>`;
    return;
  }

  albums.forEach(alb => {
    const isEnabled = alb.enabled !== false;
    const photosArr = Array.isArray(alb.photos) ? alb.photos : [];
    const count = photosArr.length || Number(alb.photoCount) || 0;
    const row = document.createElement('div');
    row.className = `fam-photo-row${isEnabled ? '' : ' is-hidden'}`;

    const thumb = document.createElement('img');
    thumb.className = 'fam-photo-thumb';
    thumb.referrerPolicy = 'no-referrer';
    thumb.loading = 'lazy';
    thumb.alt = alb.title || 'Album';
    if (photosArr[0]) {
      thumb.src = photosArr[0];
    } else {
      thumb.src = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
    }

    const info = document.createElement('div');
    info.className = 'fam-photo-info';
    const syncTime = alb.lastSyncedAt
      ? new Date(alb.lastSyncedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      : '';
    const errNote = alb.syncError ? ` • ⚠️ ${alb.syncError}` : '';
    info.innerHTML = `
      <div class="fam-photo-cap" style="font-weight:800;">📚 ${esc(alb.title || 'Family Album')}</div>
      <div class="fam-photo-meta" style="color:${alb.syncError ? '#fca5a5' : '#93c5fd'};">${count} photo${count === 1 ? '' : 's'}${syncTime ? ` • Synced ${esc(syncTime)}` : ''}${esc(errNote)}</div>
    `;

    const actions = document.createElement('div');
    actions.className = 'fam-photo-actions';

    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = `fam-photo-mini-btn ${isEnabled ? 'on' : 'off'}`;
    toggleBtn.textContent = isEnabled ? '✅ Active' : '⏸️ Paused';
    toggleBtn.onclick = () => window.toggleGooglePhotosAlbumEnabled(alb.key);

    const bottomRow = document.createElement('div');
    bottomRow.className = 'fam-photo-actions-row';

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'fam-photo-mini-btn edit';
    editBtn.textContent = '✏️';
    editBtn.title = 'Rename album label';
    editBtn.onclick = () => window.renameGooglePhotosAlbum(alb.key);

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'fam-photo-mini-btn danger';
    delBtn.textContent = '🗑️';
    delBtn.title = 'Remove album';
    delBtn.onclick = () => window.removeGooglePhotosAlbum(alb.key);

    bottomRow.appendChild(editBtn);
    bottomRow.appendChild(delBtn);
    actions.appendChild(toggleBtn);
    actions.appendChild(bottomRow);

    row.appendChild(thumb);
    row.appendChild(info);
    row.appendChild(actions);
    box.appendChild(row);
  });
}

window.editChatPhotoCaption = async (msgKey) => {
  if (role !== 'family' || !msgKey) return;
  const item = state.bulletinSnap?.[msgKey];
  if (!item) return;
  const current = String(item.text || '');
  const next = prompt('Edit photo caption for Nana (leave blank to remove caption):', current);
  if (next === null) return;
  const trimmed = next.trim();
  const editorName = NanaCore.activeFamilyMember?.name || activeFamilyMember?.name || 'Family';
  try {
    await update(ref(db, `${basePath}/bulletin/${msgKey}`), {
      text: trimmed,
      captionEditedBy: editorName,
      captionEditedAt: Date.now()
    });
  } catch (err) {
    console.warn('Could not update photo caption:', err);
    alert('Could not save caption right now. Please try again.');
  }
};

window.togglePhotoScreensaverVisibility = async (msgKey) => {
  if (role !== 'family' || !msgKey) return;
  const item = state.bulletinSnap?.[msgKey];
  if (!item) return;
  const nextHidden = !item.hideFromScreensaver;
  const editorName = NanaCore.activeFamilyMember?.name || activeFamilyMember?.name || 'Family';
  try {
    await update(ref(db, `${basePath}/bulletin/${msgKey}`), {
      hideFromScreensaver: nextHidden,
      screensaverToggledBy: editorName,
      screensaverToggledAt: Date.now()
    });
  } catch (err) {
    console.warn('Could not toggle photo visibility:', err);
    alert('Could not update photo setting right now. Please try again.');
  }
};

const cachedDeepBulletinPhotos = new Map();
const cachedDeepBulletinVideos = new Map();
let lastDeepPhotoFetchMs = 0;
let deepPhotoFetchInFlight = false;

function isBulletinPhotoItem(item) {
  if (!item || item.systemAlert) return false;
  const direct = resolveChatPhotoUrl(item);
  const fid = item.fileId || item.photoFileId || item.telegramFileId;
  return !!(direct || fid);
}

function refreshBulletinPhotoHistoryIfNeeded(force = false) {
  if (deepPhotoFetchInFlight || !refs?.bulletin) return;
  const now = Date.now();
  if (!force && (now - lastDeepPhotoFetchMs < 5 * 60 * 1000)) return;
  deepPhotoFetchInFlight = true;
  lastDeepPhotoFetchMs = now;
  onValue(
    query(refs.bulletin, limitToLast(300)),
    snap => {
      deepPhotoFetchInFlight = false;
      const val = snap.val() || {};
      const entries = Object.entries(val);
      const photos = entries
        .filter(([, item]) => isBulletinPhotoItem(item))
        .sort((a, b) => (Number(b[1]?.timestamp) || 0) - (Number(a[1]?.timestamp) || 0))
        .slice(0, 50);
      cachedDeepBulletinPhotos.clear();
      photos.forEach(([k, item]) => cachedDeepBulletinPhotos.set(k, item));

      const videos = entries
        .filter(([, item]) => !item?.systemAlert && isVideoChatItem(item))
        .sort((a, b) => (Number(b[1]?.timestamp) || 0) - (Number(a[1]?.timestamp) || 0))
        .slice(0, 50);
      cachedDeepBulletinVideos.clear();
      videos.forEach(([k, item]) => cachedDeepBulletinVideos.set(k, item));

      if (state.isPhotoScreensaverActive) {
        syncActiveScreensaverWithBulletin(false);
      }
      syncChatPhotoBrowserOnHistoryUpdate?.();
    },
    () => { deepPhotoFetchInFlight = false; },
    { onlyOnce: true }
  );
}

if (role === 'nana') {
  setTimeout(() => refreshBulletinPhotoHistoryIfNeeded(true), 2500);
}

function getAllBulletinPhotos() {
  const merged = new Map();
  cachedDeepBulletinPhotos.forEach((item, key) => {
    merged.set(key, item);
  });
  Object.entries(state.bulletinSnap || {}).forEach(([key, item]) => {
    merged.set(key, item);
  });
  return Array.from(merged.entries())
    .map(([key, item]) => ({ key, sourceType: 'chat', ...(item || {}) }))
    .filter(item => canCurrentUserSeeBulletinItem(item) && isBulletinPhotoItem(item))
    .sort((a, b) => (Number(b.timestamp) || 0) - (Number(a.timestamp) || 0));
}

function getAllBulletinChatMedia() {
  const merged = new Map();
  cachedDeepBulletinPhotos.forEach((item, key) => merged.set(key, item));
  cachedDeepBulletinVideos.forEach((item, key) => merged.set(key, item));
  Object.entries(state.bulletinSnap || {}).forEach(([key, item]) => merged.set(key, item));
  return Array.from(merged.entries())
    .map(([key, item]) => ({ key, sourceType: 'chat', ...(item || {}) }))
    .filter(item => canCurrentUserSeeBulletinItem(item) && (isBulletinPhotoItem(item) || isVideoChatItem(item)))
    .sort((a, b) => (Number(b.timestamp) || 0) - (Number(a.timestamp) || 0));
}

function getAllActiveGoogleAlbumPhotos() {
  const items = [];
  const albums = getNormalizedGoogleAlbumsList().filter(a => a.enabled !== false);
  albums.forEach(alb => {
    const urls = Array.isArray(alb.photos) ? alb.photos : [];
    const albumTitle = String(alb.title || alb.fetchedTitle || 'Family Album').trim() || 'Family Album';
    urls.forEach((url, idx) => {
      if (typeof url === 'string' && /^https:\/\//i.test(url)) {
        items.push({
          key: `galb_${alb.key}_${idx}`,
          sourceType: 'google_album',
          albumKey: alb.key,
          albumTitle,
          imageUrl: url,
          text: ''
        });
      }
    });
  });
  return items;
}

function shufflePhotoArray(arr) {
  const copy = arr.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = copy[i];
    copy[i] = copy[j];
    copy[j] = tmp;
  }
  return copy;
}

function getScreensaverModeSignature() {
  const calmAlbumBias = !!(NanaCore.isCurrentlyInEveningCalmWindow?.() && settings.eveningCalmAlbumsBias !== false);
  return [
    settings.photoScreensaverSource || 'both',
    settings.photoScreensaverOrder || 'recent_plus_shuffle',
    Number(settings.photoScreensaverMaxPhotos ?? 20) || 20,
    calmAlbumBias ? 'calm_albums' : 'normal'
  ].join('|');
}

function buildScreensaverPlaylist() {
  const srcMode = settings.photoScreensaverSource || 'both';
  const orderMode = settings.photoScreensaverOrder || 'recent_plus_shuffle';
  const maxChat = Math.max(5, Math.min(50, Number(settings.photoScreensaverMaxPhotos ?? 20) || 20));
  const calmAlbumBias = !!(NanaCore.isCurrentlyInEveningCalmWindow?.() && settings.eveningCalmAlbumsBias !== false);

  const chatPhotos = srcMode === 'albums_only'
    ? []
    : getAllBulletinPhotos().filter(item => !item.hideFromScreensaver).slice(0, maxChat);
  const albumPhotos = srcMode === 'chat_only'
    ? []
    : getAllActiveGoogleAlbumPhotos();

  if (!chatPhotos.length && !albumPhotos.length) return [];

  // Evening Calm Mode: heavily favor familiar Google Photos memory albums (4 album photos per 1 chat photo)
  if (calmAlbumBias && albumPhotos.length > 0 && srcMode !== 'chat_only') {
    const shuffledAlbums = shufflePhotoArray(albumPhotos);
    if (!chatPhotos.length) return shuffledAlbums;
    const mixed = [];
    let aIdx = 0;
    let cIdx = 0;
    while (aIdx < shuffledAlbums.length || cIdx < chatPhotos.length) {
      for (let k = 0; k < 4 && aIdx < shuffledAlbums.length; k++) {
        mixed.push(shuffledAlbums[aIdx++]);
      }
      if (cIdx < chatPhotos.length) {
        mixed.push(chatPhotos[cIdx++]);
      }
    }
    return mixed;
  }

  if (orderMode === 'newest_first') {
    return [...chatPhotos, ...albumPhotos];
  }
  if (orderMode === 'shuffle_all') {
    return shufflePhotoArray([...chatPhotos, ...albumPhotos]);
  }

  // Default: 'recent_plus_shuffle' — weave newest Telegram Chat photos with shuffled Google Photos album memories
  if (!albumPhotos.length) return chatPhotos;
  if (!chatPhotos.length) return shufflePhotoArray(albumPhotos);

  const shuffledAlbums = shufflePhotoArray(albumPhotos);
  const mixed = [];
  let cIdx = 0;
  let aIdx = 0;
  while (cIdx < chatPhotos.length || aIdx < shuffledAlbums.length) {
    if (cIdx < chatPhotos.length) {
      mixed.push(chatPhotos[cIdx++]);
    }
    for (let k = 0; k < 2 && aIdx < shuffledAlbums.length; k++) {
      mixed.push(shuffledAlbums[aIdx++]);
    }
  }
  return mixed;
}

function renderFamilyPhotosManager() {
  if (role !== 'family') return;
  const box = $('fam-photos-list-box');
  const countLbl = $('fam-photos-count-lbl');
  if (!box) return;

  const photos = getAllBulletinPhotos();
  const showingCount = photos.filter(p => !p.hideFromScreensaver).length;
  if (countLbl) {
    countLbl.textContent = photos.length
      ? `${showingCount} showing / ${photos.length} total`
      : 'No photos yet';
  }

  box.innerHTML = '';
  if (!photos.length) {
    box.innerHTML = `<div style="color:#94a3b8;font-size:0.86rem;padding:10px;">No photos have been shared in Family Chat yet. Send a photo in Telegram and it will appear here!</div>`;
    return;
  }

  photos.forEach(item => {
    const isHidden = !!item.hideFromScreensaver;
    const row = document.createElement('div');
    row.className = `fam-photo-row${isHidden ? ' is-hidden' : ''}`;

    const thumb = document.createElement('img');
    thumb.className = 'fam-photo-thumb';
    thumb.referrerPolicy = 'no-referrer';
    thumb.loading = 'lazy';
    thumb.alt = 'Family Photo';
    const direct = resolveChatPhotoUrl(item);
    const legacyFid = item.fileId || item.photoFileId || item.telegramFileId;
    if (direct) {
      thumb.src = direct;
      thumb.onerror = () => {
        if (legacyFid && !thumb.dataset.retriedProxy) {
          thumb.dataset.retriedProxy = '1';
          loadLegacyPhotoIntoImg(legacyFid, thumb);
        }
      };
    } else if (legacyFid) {
      loadLegacyPhotoIntoImg(legacyFid, thumb);
    }

    const info = document.createElement('div');
    info.className = 'fam-photo-info';
    const sender = item.fromNana ? 'Nana' : (item.author || 'Family');
    const when = formatScreensaverDayAndAgo(item.timestamp);
    const rawCap = String(item.text || '').trim();
    info.innerHTML = `
      <div class="fam-photo-meta">👤 ${esc(sender)}${when ? ` • ${esc(when)}` : ''}</div>
      <div class="fam-photo-cap${rawCap ? '' : ' empty'}">${rawCap ? esc(rawCap) : 'No caption yet'}</div>
    `;

    const actions = document.createElement('div');
    actions.className = 'fam-photo-actions';

    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = `fam-photo-mini-btn ${isHidden ? 'off' : 'on'}`;
    toggleBtn.textContent = isHidden ? '🙈 Hidden' : '✅ Showing';
    toggleBtn.title = isHidden ? 'Tap to show on Nana’s Photo Frame' : 'Tap to hide from Nana’s Photo Frame';
    toggleBtn.onclick = () => window.togglePhotoScreensaverVisibility(item.key);

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'fam-photo-mini-btn edit';
    editBtn.textContent = rawCap ? '✏️ Caption' : '➕ Caption';
    editBtn.onclick = () => window.editChatPhotoCaption(item.key);

    actions.appendChild(toggleBtn);
    actions.appendChild(editBtn);

    row.appendChild(thumb);
    row.appendChild(info);
    row.appendChild(actions);
    box.appendChild(row);
  });
}

function formatScreensaverDayAndAgo(tsMs) {
  const ts = Number(tsMs) || 0;
  if (!ts) return '';
  const d = new Date(ts);
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfPhotoDay = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.max(0, Math.round((startOfToday - startOfPhotoDay) / 86400000));

  const dayStr = d.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'short' });
  let agoStr = 'Today';
  if (diffDays === 1) agoStr = 'Yesterday';
  else if (diffDays > 1 && diffDays < 7) agoStr = `${diffDays} days ago`;
  else if (diffDays >= 7 && diffDays < 30) {
    const wks = Math.floor(diffDays / 7);
    agoStr = wks === 1 ? '1 week ago' : `${wks} weeks ago`;
  } else if (diffDays >= 30) {
    const mos = Math.max(1, Math.round(diffDays / 30));
    agoStr = mos === 1 ? '1 month ago' : `${mos} months ago`;
  }
  return `${dayStr} • ${agoStr}`;
}

function isScreensaverAllowedNow() {
  if (role !== 'nana') return false;
  if (settings.photoScreensaverEnabled === false) return false;
  if (state.isCharging !== true || state.isTabletUnplugged) return false;
  if (state.isBatteryDecreasingWhilePlugged) return false;
  if (NanaCore.isLowPowerMode?.() || NanaCore.isCurrentlyInNightWindow?.()) return false;
  if (state.currentState && state.currentState !== 'idle') return false;
  if (NanaCore.isNanaVideoActivelyPlaying?.() || NanaCore.isChatVideoActivelyPlaying?.()) return false;

  const blockingModals = [
    'nana-question-modal', 'confirm-modal', 'no-answer-modal', 'admin-pin-modal',
    'care-home-staff-modal', 'bulletin-modal', 'nana-voice-record-overlay',
    'nana-reply-chooser-overlay', 'nana-chat-video-overlay'
  ];
  for (const id of blockingModals) {
    const el = $(id);
    if (el && el.style.display === 'flex') return false;
  }
  return true;
}

function ensurePhotoScreensaverOverlay() {
  let ov = $('nana-photo-screensaver');
  if (ov) return ov;
  ov = document.createElement('div');
  ov.id = 'nana-photo-screensaver';
  ov.innerHTML = `
    <div id="nana-ss-stage" class="nana-ss-stage">
      <div class="nana-ss-photo-wrap">
        <img id="nana-ss-img" class="nana-ss-img" alt="Family Photo" referrerpolicy="no-referrer">
      </div>
      <div id="nana-ss-caption" class="nana-ss-caption align-center">
        <div id="nana-ss-meta" class="nana-ss-meta"></div>
        <div id="nana-ss-text" class="nana-ss-text"></div>
        <div class="nana-ss-hint">Tap anywhere to wake screen</div>
      </div>
    </div>
  `;
  let wakeTimer = null;
  const absorbEvent = (ev) => {
    ev?.preventDefault?.();
    ev?.stopPropagation?.();
  };
  const completeWakeFromScreensaver = (ev) => {
    absorbEvent(ev);
    clearTimeout(wakeTimer);
    // Keep overlay mounted for 60ms past pointerup/click so synthesized tap events never click a contact underneath
    wakeTimer = setTimeout(() => {
      stopPhotoScreensaver('tap');
      window.wakeScreenAndResetDimTimer?.();
      NanaCore.recordTouchActivity?.();
    }, 60);
  };
  ov.addEventListener('pointerdown', absorbEvent);
  ov.addEventListener('pointerup', completeWakeFromScreensaver);
  ov.addEventListener('click', completeWakeFromScreensaver);
  document.body.appendChild(ov);
  return ov;
}

function applyScreensaverCaptionForItem(item) {
  const cap = $('nana-ss-caption');
  const metaEl = $('nana-ss-meta');
  const textEl = $('nana-ss-text');
  if (!cap || !metaEl || !textEl || !item) return;

  const showCaption = settings.photoScreensaverShowCaption !== false;
  if (!showCaption) {
    cap.style.display = 'none';
    return;
  }

  if (item.sourceType === 'google_album') {
    if (settings.photoScreensaverShowAlbumName === false) {
      cap.style.display = 'none';
      return;
    }
    cap.style.display = '';
    metaEl.textContent = `📚 ${item.albumTitle || 'Family Album'}`;
    textEl.textContent = '';
    textEl.style.display = 'none';
    return;
  }

  cap.style.display = '';
  const sender = item.fromNana ? 'Nana' : (item.author || 'Family');
  const when = formatScreensaverDayAndAgo(item.timestamp);
  metaEl.textContent = when ? `📷 ${sender} • ${when}` : `📷 ${sender}`;

  const rawCaption = String(item.text || '').trim();
  if (rawCaption) {
    textEl.textContent = rawCaption;
    textEl.style.display = 'block';
  } else {
    textEl.textContent = '';
    textEl.style.display = 'none';
  }
}

function showScreensaverSlide(idx) {
  if (!state.isPhotoScreensaverActive || !screensaverPhotos.length) return;
  const item = screensaverPhotos[idx % screensaverPhotos.length];
  const stage = $('nana-ss-stage');
  const img = $('nana-ss-img');
  const cap = $('nana-ss-caption');
  const metaEl = $('nana-ss-meta');
  const textEl = $('nana-ss-text');
  if (!stage || !img || !cap || !metaEl || !textEl) return;

  img.classList.remove('visible');
  cap.style.opacity = '0';
  clearTimeout(screensaverFadeTimer);

  const reveal = () => {
    if (!state.isPhotoScreensaverActive) return;
    screensaverDriftToggle = !screensaverDriftToggle;
    img.classList.remove('drift-a', 'drift-b');
    void img.offsetWidth;
    img.classList.add(screensaverDriftToggle ? 'drift-a' : 'drift-b', 'visible');

    // Alternate caption band top/bottom + alignment + subtle pixel shift to prevent burn-in without overlapping the photo
    stage.classList.toggle('cap-top', idx % 2 === 1);
    const alignCls = SS_ALIGNS[idx % SS_ALIGNS.length];
    cap.className = `nana-ss-caption ${alignCls}`;
    const shiftX = Math.round((Math.random() - 0.5) * 14);
    cap.style.transform = `translateX(${shiftX}px)`;

    applyScreensaverCaptionForItem(item);
    cap.style.opacity = '1';
  };

  let directHref = '';
  screensaverFadeTimer = setTimeout(() => {
    screensaverFadeTimer = null;
    if (!state.isPhotoScreensaverActive) return;
    const direct = resolveChatPhotoUrl(item);
    const legacyFid = item.fileId || item.photoFileId || item.telegramFileId;
    img.onload = () => {
      screensaverConsecutiveErrors = 0;
      reveal();
    };
    img.onerror = () => {
      if (legacyFid && !img.dataset.ssRetried) {
        img.dataset.ssRetried = '1';
        loadLegacyPhotoIntoImg(legacyFid, img);
        return;
      }
      if (item.sourceType === 'google_album') {
        // Trigger background refresh of Google Photos CDN URLs if a link expired
        if (Date.now() - lastGoogleAlbumSyncAttemptMs > 5 * 60 * 1000) {
          refreshGoogleAlbumsIfStale(true, item.albumKey || null);
        }
      }
      screensaverConsecutiveErrors++;
      if (screensaverPhotos.length > 1 && screensaverConsecutiveErrors < screensaverPhotos.length) {
        screensaverIndex = (screensaverIndex + 1) % screensaverPhotos.length;
        showScreensaverSlide(screensaverIndex);
      } else {
        screensaverConsecutiveErrors = 0;
        stopPhotoScreensaver('broken_photo');
      }
    };
    delete img.dataset.ssRetried;
    if (direct) {
      try { directHref = new URL(direct, location.href).href; } catch (_) { directHref = direct; }
      if (img.src === directHref && img.complete && img.naturalWidth > 0) {
        screensaverConsecutiveErrors = 0;
        reveal();
        return;
      }
      img.src = direct;
    } else if (legacyFid) {
      loadLegacyPhotoIntoImg(legacyFid, img);
    } else {
      reveal();
    }
  }, 280);
}

function syncActiveScreensaverWithBulletin(forceRebuildOrder = false) {
  if (role !== 'nana') return;
  if (!state.isPhotoScreensaverActive) {
    if (document.body.classList.contains('screen-dimmed')) {
      tryStartPhotoScreensaver();
    }
    return;
  }
  const curItem = screensaverPhotos[screensaverIndex % Math.max(1, screensaverPhotos.length)];
  const nextModeSig = getScreensaverModeSignature();
  const modeChanged = forceRebuildOrder || (nextModeSig !== activeScreensaverModeSig);
  activeScreensaverModeSig = nextModeSig;

  const fresh = buildScreensaverPlaylist();
  if (!fresh.length) {
    stopPhotoScreensaver('no_photos');
    return;
  }

  if (modeChanged) {
    screensaverPhotos = fresh;
    screensaverIndex = 0;
    showScreensaverSlide(0);
    return;
  }

  // Keep existing shuffle order for remaining slides while adding/removing newly changed items
  const freshMap = new Map(fresh.map(p => [p.key, p]));
  const kept = screensaverPhotos
    .filter(p => freshMap.has(p.key))
    .map(p => freshMap.get(p.key));
  const keptKeys = new Set(kept.map(p => p.key));
  const added = fresh.filter(p => !keptKeys.has(p.key));
  screensaverPhotos = added.length ? [...added, ...kept] : kept;

  const nextIdx = curItem ? screensaverPhotos.findIndex(p => p.key === curItem.key) : -1;
  if (nextIdx === -1) {
    screensaverIndex = screensaverIndex % screensaverPhotos.length;
    showScreensaverSlide(screensaverIndex);
    return;
  }
  screensaverIndex = nextIdx;
  applyScreensaverCaptionForItem(screensaverPhotos[screensaverIndex]);
}

function scheduleScreensaverSlideTimer() {
  const intervalMs = Math.max(10, Number(settings.photoScreensaverIntervalSec ?? 30) || 30) * 1000;
  if (screensaverSlideTimer && activeScreensaverIntervalMs === intervalMs) return;
  clearInterval(screensaverSlideTimer);
  activeScreensaverIntervalMs = intervalMs;
  screensaverSlideTimer = setInterval(() => {
    if (!isScreensaverAllowedNow()) {
      stopPhotoScreensaver('guard');
      return;
    }
    screensaverIndex += 1;
    if (screensaverIndex >= screensaverPhotos.length) {
      const nextDeck = buildScreensaverPlaylist();
      if (!nextDeck.length) {
        stopPhotoScreensaver('no_photos');
        return;
      }
      screensaverPhotos = nextDeck;
      screensaverIndex = 0;
    }
    showScreensaverSlide(screensaverIndex);
  }, intervalMs);
}

function stopPhotoScreensaver(reason = 'manual') {
  clearInterval(screensaverSlideTimer);
  clearInterval(screensaverGuardInterval);
  clearTimeout(screensaverFadeTimer);
  screensaverSlideTimer = null;
  screensaverGuardInterval = null;
  screensaverFadeTimer = null;
  activeScreensaverIntervalMs = 0;
  const wasActive = state.isPhotoScreensaverActive;
  state.isPhotoScreensaverActive = false;
  const ov = $('nana-photo-screensaver');
  if (ov) ov.style.display = 'none';
  const inCall = !!(state.currentState && state.currentState !== 'idle');
  if (wasActive && reason !== 'wake' && reason !== 'tap' && !inCall && document.body.classList.contains('screen-dimmed')) {
    const dimTarget = NanaCore.isLowPowerMode?.() ? 5 : (settings.dimBrightness ?? 15);
    NanaCore.applyScreenBrightness?.(dimTarget, true);
  }
}

function getEffectiveScreensaverBrightness() {
  const base = Math.max(25, Math.min(75, Number(settings.photoScreensaverBrightness ?? 65) || 65));
  const reduction = Math.max(0, Number(state.screensaverPowerReductionPct || 0));
  return Math.max(25, base - reduction);
}

function tryStartPhotoScreensaver() {
  if (!isScreensaverAllowedNow()) return false;
  refreshGoogleAlbumsIfStale(false);
  const maxChat = Math.max(5, Math.min(50, Number(settings.photoScreensaverMaxPhotos ?? 20) || 20));
  if (getAllBulletinPhotos().length < maxChat) {
    refreshBulletinPhotoHistoryIfNeeded(false);
  }
  const photos = buildScreensaverPlaylist();
  if (!photos.length) return false;

  activeScreensaverModeSig = getScreensaverModeSignature();
  screensaverPhotos = photos;
  screensaverIndex = 0;
  state.isPhotoScreensaverActive = true;

  const ov = ensurePhotoScreensaverOverlay();
  ov.style.display = 'flex';

  // Cap brightness below full (max 75%) and step down automatically if battery dips while plugged in
  NanaCore.applyScreenBrightness?.(getEffectiveScreensaverBrightness(), true);

  showScreensaverSlide(screensaverIndex);
  activeScreensaverIntervalMs = 0;
  scheduleScreensaverSlideTimer();

  clearInterval(screensaverGuardInterval);
  screensaverGuardInterval = setInterval(() => {
    if (!isScreensaverAllowedNow()) {
      stopPhotoScreensaver(state.isBatteryDecreasingWhilePlugged ? 'battery_decreasing' : 'guard');
    }
  }, 5000);

  return true;
}

onValue(refs.googleAlbums, snap => {
  state.googleAlbumsSnap = snap.val() || {};
  if (role === 'family') {
    renderGooglePhotosAlbumsManager();
  } else if (role === 'nana') {
    refreshGoogleAlbumsIfStale(false);
    syncActiveScreensaverWithBulletin();
  }
});

if (role === 'nana') {
  setInterval(() => {
    if (state.isCharging === true && !NanaCore.isLowPowerMode?.()) {
      refreshGoogleAlbumsIfStale(false);
    }
  }, 30 * 60 * 1000);
}

hooks.onSettingsChanged.push(() => {
  if (role !== 'nana' || !state.isPhotoScreensaverActive) return;
  if (!isScreensaverAllowedNow()) {
    stopPhotoScreensaver('guard');
    return;
  }
  NanaCore.applyScreenBrightness?.(getEffectiveScreensaverBrightness(), true);
  scheduleScreensaverSlideTimer();
  syncActiveScreensaverWithBulletin();
});

hooks.tryStartPhotoScreensaver = tryStartPhotoScreensaver;
hooks.stopPhotoScreensaver = stopPhotoScreensaver;
hooks.updateScreensaverBrightness = () => {
  if (role === 'nana' && state.isPhotoScreensaverActive) {
    NanaCore.applyScreenBrightness?.(getEffectiveScreensaverBrightness(), true);
  }
};

// --- 8. FAMILY CHAT 50-PHOTO & VIDEO BROWSER (WITH 60s INACTIVITY AUTO-CLOSE) ---
const PHOTO_BROWSER_IDLE_MS = 60000;
let photoBrowserPhotos = [];
let photoBrowserIdx = 0;
let photoBrowserIdleTimer = null;
let cpbVideoReqId = 0;

function stopPhotoBrowserVideo(clearSrc = false) {
  cpbVideoReqId++;
  const vid = $('cpb-vid');
  const stage = $('cpb-vid-stage');
  if (stage) stage.classList.remove('is-playing');
  if (vid) {
    try { vid.pause(); } catch (_) {}
    if (clearSrc) {
      vid.removeAttribute('src');
      try { vid.load(); } catch (_) {}
    } else {
      try { vid.currentTime = 0; } catch (_) {}
    }
  }
}

function resetPhotoBrowserIdleTimer() {
  clearTimeout(photoBrowserIdleTimer);
  photoBrowserIdleTimer = null;
  const ov = $('chat-photo-browser-overlay');
  if (!ov || ov.style.display !== 'flex') return;
  window.wakeScreenAndResetDimTimer?.();
  const vid = $('cpb-vid');
  if (vid && !vid.paused && !vid.ended) return; // Don't auto-close while a video is playing
  photoBrowserIdleTimer = setTimeout(() => {
    window.closeChatPhotoBrowser?.();
  }, PHOTO_BROWSER_IDLE_MS);
}

async function togglePhotoBrowserVideo() {
  const item = photoBrowserPhotos[photoBrowserIdx];
  const vidStage = $('cpb-vid-stage');
  const vid = $('cpb-vid');
  const hintEl = $('cpb-vid-hint');
  if (!item || !isVideoChatItem(item) || !vidStage || !vid) return;

  if (role === 'nana' && NanaCore.isVideoBlockedByLowPower?.()) {
    if (hintEl) hintEl.textContent = state.isTabletUnplugged ? '🔌 Plug in charger to watch videos' : '🔋 Low Power Mode is active';
    return;
  }
  if (Number(item.videoFileSize || 0) > 20 * 1024 * 1024) {
    if (hintEl) hintEl.textContent = '⚠️ Video too large (>20 MB)';
    return;
  }

  if (!vid.paused && !vid.ended) {
    try { vid.pause(); } catch (_) {}
    vidStage.classList.remove('is-playing');
    if (hintEl) hintEl.textContent = 'Tap video to continue';
    resetPhotoBrowserIdleTimer();
    return;
  }

  const reqId = ++cpbVideoReqId;
  stopActiveInlineChatVideo(false);
  pauseActiveChatVoiceMessage?.();
  window.stopRadioAndSync?.(false);
  hooks.pauseVideo?.('chat_video');
  window.wakeScreenAndResetDimTimer?.();

  try {
    let src = chatVideoBlobCache.get(item.videoFileId);
    if (!src) {
      if (hintEl) hintEl.textContent = '⏳ Loading video...';
      src = await fetchChatVideoBlobUrl(item.videoFileId);
    }
    const ov = $('chat-photo-browser-overlay');
    if (reqId !== cpbVideoReqId || !ov || ov.style.display !== 'flex' || (state.currentState && state.currentState !== 'idle')) return;
    if (role === 'nana' && NanaCore.isVideoBlockedByLowPower?.()) return;

    vid.loop = false;
    if (vid.src !== src) vid.src = src;
    if (vid.ended || (vid.duration && vid.currentTime >= vid.duration - 0.15)) {
      try { vid.currentTime = 0; } catch (_) {}
    }

    const rawVol = role === 'nana' ? (Number(settings.videoVolume) || 80) : localFamilyChatVideoVol;
    vid.volume = Math.min(1.0, Math.max(0.1, Math.max(10, Math.min(100, rawVol)) / 100));

    vid.onplay = () => {
      vidStage.classList.add('is-playing');
      clearTimeout(photoBrowserIdleTimer);
      photoBrowserIdleTimer = null;
      window.wakeScreenAndResetDimTimer?.();
      if (role === 'nana' && !item.watchedByNanaAt) {
        const now = Date.now();
        item.watchedByNanaAt = now;
        item.readByNanaAt = item.readByNanaAt || now;
        if (state.bulletinSnap[item.key]) {
          state.bulletinSnap[item.key].watchedByNanaAt = now;
          state.bulletinSnap[item.key].readByNanaAt = state.bulletinSnap[item.key].readByNanaAt || now;
        }
        syncUnreadMarkersInPlace();
        update(ref(db, `${basePath}/bulletin/${item.key}`), {
          watchedByNanaAt: now,
          readByNanaAt: item.readByNanaAt
        }).catch(() => {});
      }
    };

    vid.onpause = () => {
      vidStage.classList.remove('is-playing');
      resetPhotoBrowserIdleTimer();
    };

    vid.ontimeupdate = () => {
      const now = Date.now();
      if (now - lastChatVideoWakeMs >= 5000) {
        lastChatVideoWakeMs = now;
        window.wakeScreenAndResetDimTimer?.();
      }
    };

    vid.onended = () => {
      vidStage.classList.remove('is-playing');
      try { vid.currentTime = 0; } catch (_) {}
      if (hintEl) hintEl.textContent = '▶️ Tap to watch again';
      resetPhotoBrowserIdleTimer();
    };

    await vid.play();
  } catch (err) {
    if (reqId !== cpbVideoReqId) return;
    console.warn('Media browser video load failed:', err);
    vidStage.classList.remove('is-playing');
    if (hintEl) hintEl.textContent = err?.userMessage || '⚠️ Could not load video';
    resetPhotoBrowserIdleTimer();
  }
}

function renderChatPhotoBrowserSlide() {
  const ov = $('chat-photo-browser-overlay');
  if (!ov || ov.style.display !== 'flex') return;
  const counterEl = $('cpb-counter');
  const subEl = $('cpb-sub');
  const imgEl = $('cpb-img');
  const vidStage = $('cpb-vid-stage');
  const vidEl = $('cpb-vid');
  const vidHint = $('cpb-vid-hint');
  const capEl = $('cpb-caption');
  const prevBtn = $('cpb-prev-btn');
  const nextBtn = $('cpb-next-btn');
  if (!counterEl || !subEl || !imgEl || !vidStage || !vidEl || !capEl || !prevBtn || !nextBtn) return;

  stopPhotoBrowserVideo(true);

  if (!photoBrowserPhotos.length) {
    counterEl.textContent = '🖼️ Photos & Videos';
    subEl.textContent = 'No photos or videos sent in Family Chat yet';
    imgEl.style.display = 'none';
    imgEl.removeAttribute('src');
    vidStage.style.display = 'none';
    capEl.textContent = 'When family members send photos or videos, the last 50 will appear here.';
    capEl.style.display = 'block';
    prevBtn.disabled = true;
    nextBtn.disabled = true;
    return;
  }

  photoBrowserIdx = Math.max(0, Math.min(photoBrowserIdx, photoBrowserPhotos.length - 1));
  const item = photoBrowserPhotos[photoBrowserIdx];
  const isVideo = isVideoChatItem(item);
  const isNewest = photoBrowserIdx === 0;
  counterEl.textContent = `${isVideo ? '🎬 Video' : '🖼️ Photo'} ${photoBrowserIdx + 1} of ${photoBrowserPhotos.length}${isNewest ? ' (Newest)' : ''}`;

  const sender = String(item.author || 'Family').trim();
  let dateLabel = '';
  if (item.timestamp) {
    try {
      const d = new Date(Number(item.timestamp));
      dateLabel = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) + ' • ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } catch (_) {}
  }
  subEl.textContent = dateLabel ? `From ${sender} • ${dateLabel}` : `From ${sender}`;

  const cleanCap = String(item.text || '').replace(/^(?:📷\s*Photo|📹\s*Video(?:\s*\([^)]*\))?)$/i, '').trim();
  if (cleanCap) {
    capEl.textContent = cleanCap;
    capEl.style.display = 'block';
  } else {
    capEl.textContent = '';
    capEl.style.display = 'none';
  }

  prevBtn.disabled = (photoBrowserIdx <= 0);
  nextBtn.disabled = (photoBrowserIdx >= photoBrowserPhotos.length - 1);

  if (isVideo) {
    imgEl.style.display = 'none';
    imgEl.removeAttribute('src');
    vidStage.style.display = 'flex';
    const poster = resolveChatPhotoUrl(item) || '';
    if (poster) vidEl.setAttribute('poster', poster);
    else vidEl.removeAttribute('poster');
    const durLabel = fmtVoiceDur(item.videoDurationSec);
    const durSuffix = durLabel ? ` (${durLabel})` : '';
    const tooBig = Number(item.videoFileSize || 0) > 20 * 1024 * 1024;
    if (vidHint) {
      if (tooBig) vidHint.textContent = '⚠️ Video too large (>20 MB)';
      else if (role === 'nana' && NanaCore.isVideoBlockedByLowPower?.()) vidHint.textContent = '🔌 Plug in charger to watch video';
      else vidHint.textContent = `Tap video to play${durSuffix}`;
    }
    const cachedSrc = item.videoFileId ? chatVideoBlobCache.get(item.videoFileId) : null;
    if (cachedSrc) vidEl.src = cachedSrc;
    return;
  }

  vidStage.style.display = 'none';
  imgEl.style.display = 'block';
  delete imgEl.dataset.cpbRetried;
  const direct = resolveChatPhotoUrl(item);
  const legacyFid = item.fileId || item.photoFileId || item.telegramFileId;
  imgEl.onerror = () => {
    if (legacyFid && !imgEl.dataset.cpbRetried) {
      imgEl.dataset.cpbRetried = '1';
      loadLegacyPhotoIntoImg(legacyFid, imgEl);
    }
  };
  if (direct) {
    imgEl.src = direct;
  } else if (legacyFid) {
    imgEl.removeAttribute('src');
    loadLegacyPhotoIntoImg(legacyFid, imgEl);
  } else {
    imgEl.removeAttribute('src');
  }
}

function syncChatPhotoBrowserOnHistoryUpdate() {
  const ov = $('chat-photo-browser-overlay');
  if (!ov || ov.style.display !== 'flex') return;
  const curKey = photoBrowserPhotos[photoBrowserIdx]?.key;
  const fresh = getAllBulletinChatMedia().slice(0, 50);
  photoBrowserPhotos = fresh;
  if (curKey) {
    const found = fresh.findIndex(p => p.key === curKey);
    if (found >= 0) photoBrowserIdx = found;
  }
  // Don't interrupt an actively playing video slide when history sync finishes
  const vid = $('cpb-vid');
  if (vid && !vid.paused && !vid.ended) {
    const item = photoBrowserPhotos[photoBrowserIdx];
    if (item) {
      const isNewest = photoBrowserIdx === 0;
      const counterEl = $('cpb-counter');
      const prevBtn = $('cpb-prev-btn');
      const nextBtn = $('cpb-next-btn');
      if (counterEl) counterEl.textContent = `🎬 Video ${photoBrowserIdx + 1} of ${photoBrowserPhotos.length}${isNewest ? ' (Newest)' : ''}`;
      if (prevBtn) prevBtn.disabled = (photoBrowserIdx <= 0);
      if (nextBtn) nextBtn.disabled = (photoBrowserIdx >= photoBrowserPhotos.length - 1);
    }
    return;
  }
  renderChatPhotoBrowserSlide();
}

function flashPhotoBrowserNavBtn(id) {
  const btn = $(id);
  if (!btn) return;
  btn.classList.add('feather-tap-flash');
  setTimeout(() => btn.classList.remove('feather-tap-flash'), 200);
}

function ensureChatPhotoBrowserOverlay() {
  let ov = $('chat-photo-browser-overlay');
  if (ov) return ov;
  ov = document.createElement('div');
  ov.id = 'chat-photo-browser-overlay';
  ov.setAttribute('oncontextmenu', 'return false;');
  ov.innerHTML = `
    <div class="cpb-header">
      <div class="cpb-meta">
        <div id="cpb-counter" class="cpb-counter">🖼️ Photo 1 of 1</div>
        <div id="cpb-sub" class="cpb-sub">From Family</div>
      </div>
      <button type="button" id="cpb-close-btn" class="cpb-close-btn">✖ Close</button>
    </div>
    <div id="cpb-stage" class="cpb-stage">
      <img id="cpb-img" class="cpb-img" alt="Family Chat Photo" referrerpolicy="no-referrer" />
      <div id="cpb-vid-stage" class="cpb-vid-stage">
        <video id="cpb-vid" class="cpb-vid" playsinline preload="metadata"></video>
        <div class="nana-chat-video-tap-overlay">
          <div class="nana-chat-video-play-badge">▶️</div>
          <div id="cpb-vid-hint" class="nana-chat-video-hint-label">Tap video to play</div>
        </div>
      </div>
      <div id="cpb-caption" class="cpb-caption" style="display:none;"></div>
    </div>
    <div class="cpb-nav-row">
      <button type="button" id="cpb-prev-btn" class="cpb-nav-btn">⬅️ Newer</button>
      <button type="button" id="cpb-next-btn" class="cpb-nav-btn">Older ➡️</button>
    </div>
  `;
  document.body.appendChild(ov);

  ov.addEventListener('pointerdown', () => resetPhotoBrowserIdleTimer(), { passive: true });

  NanaCore.bindFeatherTap($('cpb-close-btn'), () => {
    NanaCore.swallowGhostClick?.();
    window.closeChatPhotoBrowser();
  }, { instant: true });

  NanaCore.bindFeatherTap($('cpb-vid-stage'), () => {
    togglePhotoBrowserVideo();
  }, { instant: false, maxMovePx: 32 });

  NanaCore.bindFeatherTap($('cpb-prev-btn'), () => {
    resetPhotoBrowserIdleTimer();
    if (photoBrowserIdx > 0) {
      photoBrowserIdx -= 1;
      renderChatPhotoBrowserSlide();
    }
  }, { instant: true });

  NanaCore.bindFeatherTap($('cpb-next-btn'), () => {
    resetPhotoBrowserIdleTimer();
    if (photoBrowserIdx < photoBrowserPhotos.length - 1) {
      photoBrowserIdx += 1;
      renderChatPhotoBrowserSlide();
    }
  }, { instant: true });

  // Horizontal swipe support on the media stage
  const stage = $('cpb-stage');
  let swipeStart = null;
  stage?.addEventListener('pointerdown', (ev) => {
    if (ev.isPrimary === false) return;
    swipeStart = { id: ev.pointerId, x: ev.clientX, y: ev.clientY };
  }, { passive: true });
  stage?.addEventListener('pointerup', (ev) => {
    if (!swipeStart || ev.pointerId !== swipeStart.id) return;
    const dx = ev.clientX - swipeStart.x;
    const dy = ev.clientY - swipeStart.y;
    swipeStart = null;
    if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.2) {
      resetPhotoBrowserIdleTimer();
      if (dx < 0 && photoBrowserIdx < photoBrowserPhotos.length - 1) {
        photoBrowserIdx += 1;
        renderChatPhotoBrowserSlide();
      } else if (dx > 0 && photoBrowserIdx > 0) {
        photoBrowserIdx -= 1;
        renderChatPhotoBrowserSlide();
      }
      return;
    }
    // Plain tap on a photo: right half = Older, left half = Newer (videos keep their own tap-to-play)
    if (Math.hypot(dx, dy) > 24) return;
    if (ev.target?.closest?.('#cpb-vid-stage') && $('cpb-vid-stage')?.style.display !== 'none') return;
    const rect = stage.getBoundingClientRect();
    const goOlder = ev.clientX >= rect.left + rect.width / 2;
    resetPhotoBrowserIdleTimer();
    state.lastTapHandledMs = Date.now();
    if (goOlder && photoBrowserIdx < photoBrowserPhotos.length - 1) {
      photoBrowserIdx += 1;
      renderChatPhotoBrowserSlide();
      flashPhotoBrowserNavBtn('cpb-next-btn');
    } else if (!goOlder && photoBrowserIdx > 0) {
      photoBrowserIdx -= 1;
      renderChatPhotoBrowserSlide();
      flashPhotoBrowserNavBtn('cpb-prev-btn');
    }
  }, { passive: true });
  stage?.addEventListener('pointercancel', () => { swipeStart = null; }, { passive: true });

  return ov;
}

window.openChatPhotoBrowser = () => {
  if (role === 'nana' && chatKbClosedAtMs > 0 && (Date.now() - chatKbClosedAtMs) < 750) return;
  refreshBulletinPhotoHistoryIfNeeded(false);
  photoBrowserPhotos = getAllBulletinChatMedia().slice(0, 50);
  photoBrowserIdx = 0;
  if (role === 'nana') {
    NanaCore.markDiagMeaningfulAction?.();
    NanaCore.logDiagEvent?.('chat', 'photos_open', `${photoBrowserPhotos.length} items`);
  }
  const ov = ensureChatPhotoBrowserOverlay();
  ov.style.display = 'flex';
  renderChatPhotoBrowserSlide();
  resetPhotoBrowserIdleTimer();
};

window.closeChatPhotoBrowser = () => {
  clearTimeout(photoBrowserIdleTimer);
  photoBrowserIdleTimer = null;
  stopPhotoBrowserVideo(true);
  const ov = $('chat-photo-browser-overlay');
  if (ov) ov.style.display = 'none';
  window.wakeScreenAndResetDimTimer?.();
};

const openPhotoBrowserBtn = $('nana-open-photo-browser-btn');
if (openPhotoBrowserBtn) {
  openPhotoBrowserBtn.onclick = null;
  openPhotoBrowserBtn.removeAttribute('onclick');
  NanaCore.bindFeatherTap(openPhotoBrowserBtn, () => window.openChatPhotoBrowser(), { instant: true });
}