/**
 * Preloaded Bilingual Starter Library & Offline English <-> Bengali Glossary for পড়াশোনা
 */
export const OFFLINE_GLOSSARY = {
  // English -> Bengali
  'solitude': { lang: 'en', phonetic: '/ˈsɒl.ɪ.tjuːd/', bn: 'নির্জনতা, একাকিত্ব', meaning: 'The state of being peacefully alone.', synonyms: ['seclusion', 'tranquility'], antonyms: ['crowd', 'company'] },
  'ephemeral': { lang: 'en', phonetic: '/ɪˈfem.ər.əl/', bn: 'ক্ষণস্থায়ী, অল্পকালস্থায়ী', meaning: 'Lasting for a very short time.', synonyms: ['fleeting', 'transient'], antonyms: ['eternal', 'permanent'] },
  'melancholy': { lang: 'en', phonetic: '/ˈmel.əŋ.kɒl.i/', bn: 'বিষণ্ণতা, উদাসীনতা', meaning: 'A deep, pensive, gentle sadness.', synonyms: ['wistfulness', 'sorrow'], antonyms: ['joy', 'cheerfulness'] },
  'serenity': { lang: 'en', phonetic: '/səˈren.ə.ti/', bn: 'প্রশান্তি, স্থিরতা', meaning: 'The state of being calm, peaceful, and untroubled.', synonyms: ['calmness', 'peace'], antonyms: ['turmoil', 'agitation'] },
  'wanderlust': { lang: 'en', phonetic: '/ˈwɒn.də.lʌst/', bn: 'ভ্রমণপিপাসা', meaning: 'A strong desire to travel and explore the world.', synonyms: ['restlessness', 'itchy feet'], antonyms: ['homebody'] },
  'luminous': { lang: 'en', phonetic: '/ˈluː.mɪ.nəs/', bn: 'উজ্জ্বল, দীপ্তিময়', meaning: 'Full of or shedding steady light; radiant.', synonyms: ['radiant', 'glowing'], antonyms: ['dim', 'murky'] },
  'nostalgia': { lang: 'en', phonetic: '/nɒsˈtæl.dʒə/', bn: 'স্মৃতিকাতরতা', meaning: 'A sentimental longing for a past time or place.', synonyms: ['reminiscence', 'wistfulness'], antonyms: ['indifference'] },
  'resilience': { lang: 'en', phonetic: '/rɪˈzɪl.jəns/', bn: 'স্থিতিস্থাপকতা, মানসিক দৃঢ়তা', meaning: 'The capacity to recover quickly from difficulties.', synonyms: ['grit', 'endurance'], antonyms: ['fragility'] },
  'contemplation': { lang: 'en', phonetic: '/ˌkɒn.təmˈpleɪ.ʃən/', bn: 'ধ্যান, গভীর চিন্তা', meaning: 'Deep reflective thought.', synonyms: ['reflection', 'meditation'], antonyms: ['impulsiveness'] },
  'wilderness': { lang: 'en', phonetic: '/ˈwɪl.də.nəs/', bn: 'অরণ্য, জনমানবহীন প্রান্তর', meaning: 'An uncultivated, uninhabited, and inhospitable natural region.', synonyms: ['forest', 'backcountry'], antonyms: ['metropolis'] },

  // Bengali -> English
  'অরণ্য': { lang: 'bn', phonetic: 'ɔ-ron-nyo', bn: 'গভীর বনভূমি', meaning: 'Forest, deep woods, wilderness.', synonyms: ['বন', 'কানন'], antonyms: ['নগর'] },
  'নির্জনতা': { lang: 'bn', phonetic: 'nir-jo-no-ta', bn: 'জনশূন্য শান্ত পরিবেশ', meaning: 'Solitude, quiet seclusion, stillness.', synonyms: ['একাকিত্ব', 'নিঃসঙ্গতা'], antonyms: ['কোলাহল'] },
  'স্মৃতিকাতরতা': { lang: 'bn', phonetic: 'smri-ti-ka-to-ro-ta', bn: 'অতীতের জন্য মধুর বেদনা', meaning: 'Nostalgia, fond longing for the past.', synonyms: ['পিছুটান'], antonyms: ['বিস্মৃতি'] },
  'প্রশান্তি': { lang: 'bn', phonetic: 'pro-shan-ti', bn: 'গভীর মানসিক শান্তি', meaning: 'Serenity, profound inner peace.', synonyms: ['শান্তি', 'স্থিরতা'], antonyms: ['অস্থিরতা'] },
  'গোধূলি': { lang: 'bn', phonetic: 'go-dhu-li', bn: 'সূর্যাস্তের পরবর্তী মায়াবী সময়', meaning: 'Twilight, dusk, the golden hour after sunset.', synonyms: ['সাঁঝবেলা', 'সন্ধ্যা'], antonyms: ['ঊষা'] },
  'পথিক': { lang: 'bn', phonetic: 'po-thik', bn: 'যাত্রী, ভ্রমণকারী', meaning: 'Traveler, wayfarer, wanderer.', synonyms: ['পর্যটক', 'মুসাফির'], antonyms: ['গৃহী'] },
  'অমলিন': { lang: 'bn', phonetic: 'o-mo-lin', bn: 'যা কখনো ম্লান হয় না', meaning: 'Unfading, stainless, forever fresh.', synonyms: ['চিরনবীন', 'উজ্জ্বল'], antonyms: ['ম্লান'] },
  'অনুভব': { lang: 'bn', phonetic: 'o-nu-bhob', bn: 'হৃদয় দিয়ে উপলব্ধি করা', meaning: 'Perception, feeling, deep realization.', synonyms: ['উপলব্ধি', 'চেতনা'], antonyms: ['অসাড়তা'] },
  'জ্যোৎস্না': { lang: 'bn', phonetic: 'jyots-na', bn: 'চাঁদের মায়াবী আলো', meaning: 'Moonlight, silvery lunar glow.', synonyms: ['চাঁদনি'], antonyms: ['অমাবস্যা'] }
};

export const DEMO_BOOKS = [
  {
    id: 'demo_aranyer_bilingual',
    title: 'অরণ্যের সন্ধ্যা ও পড়াশোনা গাইড',
    author: 'পড়াশোনা Literary Studio',
    format: 'md',
    palette: 1,
    collection: 'বাংলা সাহিত্য',
    favorite: true,
    totalPages: 4,
    currentPage: 1,
    contentPages: [
      `# অরণ্যের সন্ধ্যা · Evening in the Wilderness

গোধূলি বেলা যখন শালবনের মাথায় লাল আলো ছড়িয়ে দেয়, তখন শহরের সমস্ত কোলাহল যেন বহু দূরে মিলিয়ে যায়। বাতাসে শুকনো পাতার মৃদু শব্দ আর দূরের পাহাড়ি ঝর্ণার ধ্বনি এক গভীর প্রশান্তি এনে দেয়।

When twilight settles gently across the sal forest, the noise of the city dissolves into serene solitude. Every rustle of dry leaves carries a quiet melody of contemplation and renewal.

> "অরণ্য মানুষকে কেবল আশ্রয় দেয় না, নিজের ভেতরের নিস্তব্ধতাকে চিনতে শেখায়।"

Try selecting any word like **নির্জনতা**, **গোধূলি**, **solitude**, or **serenity** right here! The floating studio bar lets you highlight in 5 literary colors, add sticky notes, generate a PNG Quote Card, check English ↔ Bengali meaning, or search on Google.`,

      `# দ্বিভাষিক পাঠ ও শ্রবণ · Bilingual Reading & TTS

পড়াশোনা অ্যাপের বুদ্ধিমান Text-to-Speech (TTS) ইঞ্জিন স্বয়ংক্রিয়ভাবে বাংলা এবং ইংরেজি বাক্য শনাক্ত করতে পারে। একই পৃষ্ঠায় দুই ভাষার লেখা থাকলেও এটি প্রতিটি অনুচ্ছেদের সীমা বজায় রেখে স্বাভাবিকভাবে পড়ে শোনায়।

Our multilingual TTS engine automatically detects Bengali Unicode segments and English passages sentence by sentence. Tap the headphones icon in the top bar to test live sentence highlighting, adjustable speed, and the built-in sleep timer.

পাহাড়ের নির্জন পথে হাঁটতে হাঁটতে পথিক বুঝতে পারে, স্মৃতিকাতরতা কোনো দুর্বলতা নয়—বরং জীবনের অমলিন মুহূর্তগুলোকে নতুন করে অনুভব করার এক শিল্প।

Even under moonlight—জ্যোৎস্না ভরা রাতে—quiet reading turns fleeting ephemeral hours into lasting resilience and clarity.`,

      `# জ্যামিতিক হাইলাইট ও পিডিএফ স্টুডিও · Geometric PDF Engine

এই PWA-তে PDF হাইলাইটগুলো আর সাধারণ টেক্সট ম্যাচিংয়ের ওপর নির্ভর করে না। প্রতিটি উদ্ধৃতি পৃষ্ঠার সাপেক্ষে normalized (0..1) জ্যামিতিক আয়তক্ষেত্র (rectangles) হিসেবে সংরক্ষিত হয় এবং একটি স্বাধীন SVG স্তরে প্রদর্শিত হয়।

Key capabilities built into this studio:
- **Horizontal Tap Zones:** Tap the right third of the screen to flip forward, the left third to go back, and the center to toggle controls.
- **Floating Pan Lock (|↔| Lock):** Lock horizontal scrolling while zoomed into dense columns so vertical reading never drifts sideways.
- **Touch Lock Shield:** Prevent accidental taps while holding your phone; hold the unlock pill for 1.5 seconds to resume.
- **Annotated PDF Export:** Embed your geometric highlights directly into a downloadable PDF file using pdf-lib.`,

      `# সম্পূর্ণ অফলাইন ব্যাকআপ · Full ZIP Library Backup

ব্যাকআপ কেন্দ্রে (Backup & Offline) গিয়ে আপনি আপনার সমস্ত PDF ফাইল, উদ্ধৃতি, নোট, বুকমার্ক, ব্যক্তিগত শব্দকোষ এবং পড়ার পরিসংখ্যান একটি মাত্র versioned ZIP ফাইলে সংরক্ষণ করতে পারবেন।

When restoring a ZIP archive, পড়াশোনা validates the manifest first, shows a complete preview of books and notes inside, and lets you choose between **Merge** (safe union) or **Replace All**.

Import your own PDF, Markdown (.md), or Text (.txt) files from the Library using the **Import** button, and enjoy distraction-free reading anywhere—even completely offline.`
    ]
  },
  {
    id: 'demo_travel_reflections',
    title: 'পাহাড়ি পথের ডায়েরি · Mountain Road Reflections',
    author: 'সংকলিত রচনা · Travel Notes',
    format: 'txt',
    palette: 2,
    collection: 'ভ্রমণকাহিনি',
    favorite: false,
    totalPages: 2,
    currentPage: 1,
    contentPages: [
      `# সকালের কুয়াশা ও পাহাড়ি বাঁক

ভোরের প্রথম আলো যখন কুয়াশা ভেদ করে পাহাড়ি রাস্তায় পড়ে, তখন মনে হয় সময় যেন থমকে দাঁড়িয়েছে। এক কাপ গরম চায়ের ধোঁয়া আর দূর দিগন্তের নীলচে পর্বতমালা—ভ্রমণপিপাসা মেটানোর জন্য এর চেয়ে সুন্দর সকাল আর কী হতে পারে!

There is a luminous calm along empty mountain roads at dawn. Without schedules or crowds, wanderlust becomes a form of quiet meditation where every turn reveals a fresh horizon.`,

      `# নোট ও উদ্ধৃতির সংগ্রহ

ভালো বই আর নিরিবিলি ভ্রমণ—দুটিরই আসল সৌন্দর্য লুকিয়ে থাকে ধীরগতিতে। তাড়াহুড়ো না করে প্রতিটি লাইন পড়া, প্রিয় বাক্যগুলোকে রঙে দাগিয়ে রাখা এবং নতুন শব্দের অর্থ খুঁজে নেওয়া পাঠের আনন্দকে বহুগুণ বাড়িয়ে দেয়।

Highlight any line above, tap **Card** to render a bespoke typography Quote Card, or tap **Vocab** in the main menu to practice saved English and Bengali words as flashcards.`
    ]
  }
];
