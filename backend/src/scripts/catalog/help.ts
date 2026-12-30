// Rhythm's help, one short page per question. The assistant's Support
// specialist searches these (assistant/help.ts) and answers from them. When a
// button or a rule in the app changes, change its page here too: this is what
// people get told.

export interface HelpPage {
  slug: string;
  title: string;
  /** What people call it when they don't use the words on the page: English, Hindi, and Hindi in Latin letters. Only for finding the page. */
  words: string;
  body: string;
}

const p = (slug: string, title: string, words: string, body: string): HelpPage => ({ slug, title, words, body: body.trim().replace(/\n +/g, '\n') });

export const helpPages: HelpPage[] = [
  p(
    'reminder-missing',
    "A reminder or notification didn't arrive",
    'sound, ring, quiet, nothing comes, आवाज़, no alert, not working, stopped coming, never came, silent, late रिमाइंडर सूचना नोटिफिकेशन नहीं मिला, नहीं आया, नहीं आता, बंद हो गए reminder notification nahi aaya, nahi mila, nahi aata',
    `Look at Settings, Notifications, Recent notifications. It lists what Rhythm sent and how.
    "Sent by push" but nothing on the phone: the phone itself is blocking it. Allow notifications for Rhythm (or the browser) in the phone's own settings, and check Do Not Disturb and battery saving.
    "Nowhere to send it": no way to reach you is set up. Open Settings on that phone and tap "Turn on for this device".
    "Not needed, it was done": the task was ticked off before the reminder went out.
    Not in the list: the task's reminder is off, the task is paused, or it belongs to someone else, who got the reminder instead. Open the task and check "Remind if it's not done".
    "Send a test notification" in Settings shows which ways work right now.`,
  ),
  p(
    'turn-on-notifications',
    'Turn notifications on or off on a phone or computer',
    'turn off, too many, disable, new phone, another device, सूचनाएँ, नए फोन पर, बंद, naye phone, switch on, enable, allow, permission, blocked, push, alerts, browser not supported सूचना नोटिफिकेशन चालू करना, ऑन, अनुमति, ब्लॉक notification chalu, on karna, allow',
    `On the phone or computer that should get them, open Settings, Notifications, and tap "Turn on for this device". The browser asks for permission: choose Allow. Each device is turned on separately.
    On an iPhone, first add Rhythm to the Home Screen and open it from there; Safari only allows notifications for apps on the Home Screen.
    If it says this browser doesn't support push notifications, use email or the ntfy app instead. If you once chose Block, allow notifications for the site again in the browser's settings.
    To stop them, tap "Turn off for this device" in the same place, or switch off "Push notifications" or "Email" there. The reminder of a single task is switched off in the task.`,
  ),
  p(
    'install-on-phone',
    'Put Rhythm on the Home Screen of an iPhone or Android phone',
    'install, download, app store, play store, icon, mobile app ऐप इंस्टॉल, डाउनलोड, डालना, फोन में लगाना, मोबाइल app install, download, phone mein dalna, mobile',
    `iPhone: open Rhythm in Safari, tap the Share button, then "Add to Home Screen". Open it from the new icon and sign in.
    Android: open Rhythm in Chrome, tap the menu with three dots, then "Install app" or "Add to Home screen".
    It then opens like any other app. On an iPhone this is also what makes push notifications possible.`,
  ),
  p(
    'ntfy',
    'Get reminders in the ntfy app',
    'topic, leaked, setup एनटीएफवाई, टॉपिक, लगाना lagana, setup',
    `ntfy is a free app for Android and iPhone that shows reminders with Done and Snooze buttons. In Settings, Notifications, tap "Turn on ntfy". Rhythm shows a server and a topic. In the ntfy app tap +, paste the topic, turn on "Use another server" and paste the server. Then send a test notification.
    The topic is private: anyone who has it can read your reminders. If it gets out, tap "Get a new topic". If Settings doesn't show ntfy, this Rhythm server doesn't have it set up.`,
  ),
  p(
    'reminder-times',
    'When reminders are sent, and telling someone else',
    'be told, pills, tablets, more time, nag, earlier, later, गोली, how long, minutes, wait, exactly on time, early, snooze, escalate, tell someone else, forgets medicine, let me know कितने मिनट बाद, कितनी देर, समय पर, याद दिलाना, भूल जाए तो, दवा, पता चलेगा, दूसरे को बताना kitne minute baad, kitni der, yaad dilana, dawa, bhool jaye to batana',
    `A task has a time it should be done by. If it isn't ticked off by then, Rhythm waits for "Remind after" (15 minutes unless you change it) and reminds the person it belongs to. A task for anyone in the group reminds everyone in it. A child without an account is reminded through the group's owner and admins.
    "Also remind at the due time" adds a heads-up at the time itself.
    "If it's still not done, also tell" picks someone who hears about it later, for example you when Papa hasn't taken his tablet. They need their own account.
    Snooze on a notification reminds you again in 15 minutes.`,
  ),
  p(
    'webhooks',
    'Send reminders to Slack, Discord or Home Assistant',
    'integration, connect Slack, Discord, Home Assistant, chat, automation वेबहुक, जोड़ना integration',
    `In Settings, Webhooks, paste the webhook URL from Slack, Discord, Home Assistant or anything that accepts a POST request, and tap "Add webhook". Rhythm shows a signing secret once; the receiver can use it to check the request came from Rhythm. You can have up to 3. The list shows whether the last delivery worked.`,
  ),
  p(
    'add-task',
    'Add or change a task',
    'create, edit, rename, change the time, chore, to-do, reminder for something नया काम जोड़ना, बनाना, टास्क, समय बदलना naya task, kaam banana, jodna, time badalna',
    `On Tasks, tap "New task". Give it a name, how often, the time it should be done by, who does it, and whether to remind. To change one, tap it in the list, change it and tap "Save task". To add a chore for the whole home, choose the family group first; with "Anyone in the group", whoever does it ticks it off for everyone.
    You can also ask Rhythm: "Remind me to water the plants every Tuesday at 9".`,
  ),
  p(
    'repeats',
    'How often a task can repeat',
    'repeat, recurring, frequency, schedule, every two weeks, fortnight, missed a day, skip, miss दोहराना, हर दिन, रोज़, हर हफ़्ते, हर महीने, हर साल, बार बार, छूट गया har din, roz, har hafte, har mahine, dohrana, chhoot gaya',
    `Every day. On some days of the week, like Monday and Thursday. A few times a week on any day, checked at the end of the week. Every few days, counted from a date. Some days after it was last done, like changing the bedsheets 7 days after. Every month on a date; the 31st means the last day of a shorter month. Every year, for birthdays and renewals. Or just once.
    A missed daily or weekly task is simply missed. Bills, one-offs, monthly, yearly and every-few-days tasks stay on Today until they're done.`,
  ),
  p(
    'tick-off',
    'Tick something off, undo it, or fill in an earlier day',
    'done, complete, mark, check, uncheck, untick, mistake, wrong, forgot to tick, yesterday पूरा, टिक करना, गलती से, वापस, कल का, निशान tick karna, galti se, wapas, kal ka, pura',
    `On Today, tap a task to mark it done. Tap it again to undo. To fill in an earlier day, go back a day at the top of Today; the last 7 days can still be changed. A late bill or one-off can be ticked off however late it is.`,
  ),
  p(
    'pause-delete',
    'Pause or delete a task',
    'erase, hide, for a month, for a while, permanently, गलती से मिट गया, remove, get rid of, stop, holiday, vacation, away, ill, bring back, restore, archive हटाना, मिटाना, डिलीट, रोकना, बंद करना, छुट्टी hatana, delete, band karna, rokna, chhutti, kuch din',
    `Open the task from Tasks. "Paused" hides it from Today and stops its reminders until you switch it back; its history stays. "Delete task" removes it with its history, for everyone in the group, and can't be undone. For a holiday or an illness, pause it.`,
  ),
  p(
    'ticks-itself',
    'Tasks that tick themselves off',
    'automatic, automatically, by itself, already ticked, auto complete अपने आप, खुद, ऑटोमैटिक, टिक apne aap, khud, automatic',
    `A task can tick itself off when you log something: a meal, a workout or your weight. Open the task and choose it under "Ticks itself when you log". Logging lunch on Food then ticks off Lunch on Today, the first set of a workout ticks off Gym, and logging your weight ticks off Weigh in. It works for your own tasks, not for chores that anyone can do.`,
  ),
  p(
    'family-groups',
    'Share tasks with your family',
    'start a group, house, parents, daughter, son, young, share, household, wife, husband, child, kid, no phone, no account, roles, admin, owner, member, leave परिवार, घरवाले, समूह, ग्रुप बनाना, बच्चा, साझा, पत्नी, पति parivar, family group banana, bachcha, share',
    `On Family, tap "New group" and name it, for example Home. Tasks, recipes, the meal plan and the shopping list in a group are shared with everyone in it. Your own Personal group is only yours.
    Tap "Add someone" to add people. Choose "No account" for a child or anyone without a phone: you tick off their tasks and get their reminders.
    Owners and admins can manage the group; members can use everything in it. "Add household chores" adds a ready-made list to start from.`,
  ),
  p(
    'invite',
    'Invite someone, or give them their own login',
    'mum, mom, dad, brother, sister, new person, माँ, भाई, बहन, अकाउंट बनाना, maa, bhai, behen, join, link, invitation, expired, own login, account for my son, daughter, mother, father, parents, wife, husband जोड़ना, बुलाना, न्योता, लिंक भेजना, मम्मी, पापा, शामिल jodna, bulana, link bhejna, mummy, papa, shamil',
    `On Family, open the group, tap "Add someone", choose "Send a link" and send it, for example on WhatsApp. Anyone with a group link can join for 7 days, up to 10 people, so send it to family only. "Turn off" ends a link early.
    For someone you added without an account, tap "Invite" next to their name. That link works once: they sign in on their own phone, and their tasks and history come with them.
    New people create an account first. On some servers that only works from the home network.`,
  ),
  p(
    'appearance',
    'Change the look, the text size or the language',
    'black, white, background, tiny, glasses, eyes, hard to read, small letters, font size, bigger, larger, zoom, see, read, dark mode, night, colour, color, theme, fun, child, English, Hindi, translate अक्षर बड़े, छोटे, लिखावट, रंग, डार्क, थीम, भाषा बदलना, हिंदी, अंग्रेज़ी, बच्चों bhasha badalna, akshar bade, chhote, rang, theme, hindi mein, angrezi',
    `Settings, Appearance has the themes Match device, Light, Dark, Kids (bright, rounder and bigger) and Large text (bigger text and stronger contrast, made for parents and grandparents). The language is English or Hindi; what isn't translated yet shows in English. Both are saved to your account, so they follow you to every device.`,
  ),
  p(
    'time-zone',
    'Change your name or time zone',
    'moved, abroad, travel, wrong hour, clock, country, rename myself, change name, spelling नाम बदलना, समय गलत, देश, यात्रा, विदेश naam badalna, time galat, desh, videsh',
    `Settings, Profile. Your own tasks and reminders follow your time zone. A family group has its own time zone, so reminders at home keep the home's time while you travel.`,
  ),
  p(
    'workouts',
    'Log a workout, and use routines',
    'gym, training, exercise, sets, reps, plan, own exercise, custom, pounds, lbs, kilos, units कसरत, जिम, व्यायाम, एक्सरसाइज़, लिखना, रूटीन kasrat, gym, vyayam, exercise, routine banana',
    `On Fitness, tap "Start workout". Add an exercise, fill in weight and reps, and log each set. The next set is filled in for you, and shows 2.5 kg more when you hit every rep last time. "Finish workout" ends it. Only one workout is in progress at a time.
    A routine is a workout you repeat, like Push day. Make one with "New routine", or save a workout with "Save as a routine". Start it in one tap; the one you did longest ago is marked "Up next".
    You can add your own exercises when you search for one. Weights are in kilos. Only you see your workouts.`,
  ),
  p(
    'weight',
    'Track your weight and set a goal',
    'twice, second time, per week, too fast, body, scale, weigh, kilos, pounds, lose, gain, target, too low, wrong value, correct, chart, trend वजन, तराज़ू, किलो, लक्ष्य, दर्ज करना, घटाना, बढ़ाना, कम करना wazan, vajan, kilo, goal, likhna, kam karna',
    `On Fitness, tap the weight card, then "Log weight". One value a day; logging again the same day replaces it. Tap a value in the history to change or delete it.
    The big number is the trend, not this morning's scale: water and food move the scale from day to day, and the trend evens that out. After two weeks it also says how fast your weight is changing.
    "Set a goal" asks for a weight and, if you like, a date. Rhythm won't take a goal below a healthy weight for your height, or one that needs more than 1 kg a week. It's meant for adults.
    "Remind me" adds a weekly Weigh in task that ticks itself off. Only you can see your weight.`,
  ),
  p(
    'food-log',
    'Log food and set daily goals',
    'fruit, snack, rice, milk, tea, eaten, फल, चाय, eat, ate, meal, calories, protein, carbs, nutrition, diet, grams, breakfast, lunch, dinner, not in the list, missing food खाना, खाया, भोजन, कैलोरी, प्रोटीन, नाश्ता, लिखना khana, khaya, calorie, protein, nashta, likhna',
    `On Food, tap Add next to a meal, search for the food and enter the grams or a serving. Not in the list? "Add your own food" with the values from its label. Recent foods can be logged again in one tap.
    Daily goals for calories, protein, carbs and fat are in Settings, under Daily nutrition goals. Only you see what you ate.`,
  ),
  p(
    'meal-plan',
    'Plan meals, recipes and the shopping list',
    'supermarket, market, store, vegetables, menu, dinners, बाज़ार, shopping, groceries, grocery, buy, ingredients, cook, weekly menu, aisle, missing item किराना, राशन, खरीदारी, सामान, सूची, लिस्ट, रेसिपी, पकाना, सब्ज़ी kirana, ration, kharidari, saman, list, recipe, sabzi',
    `Food has four tabs: Log, Plan, Recipes and Groceries. Add recipes with their ingredients, then plan a week of meals. The shopping list adds itself up from the plan, sorted by aisle, and everyone in the group sees it live. Tick things off at the shop. If the plan grows later, the item comes back with only what's missing.
    Things that are usually at home, like salt, stay off the list until you tap "Need it". Anything else, like dish soap, goes on with "Add item".`,
  ),
  p(
    'bills',
    'Bills, and paying them',
    'pay, payment, electricity, rent, subscription, due, early, amount changed, invoice बिल, बिजली, किराया, भुगतान, चुकाना, जोड़ना, रकम bijli, bill, kiraya, bhugtan, chukana, dalna',
    `A bill is a task with an amount. Add it on Money, Bills, or fill in Amount on a task. It shows on Today on its day and stays until it's paid. Ticking it off records the amount as spent; unticking takes that away again. A bill can be paid up to 35 days early. When a bill changes, open it and change the amount.`,
  ),
  p(
    'money',
    'Accounts, budgets and the money forecast',
    'bank, balance, savings, salary, income, afford, spend, spending, expenses, budget, cash, safe to spend, forecast पैसा, पैसे, खर्च, बजट, बैंक, खाता, बचत, तनख्वाह, आमदनी paisa, paise, kharcha, budget, bank, khata, bachat, salary',
    `Money, Accounts holds what your bank, cash, deposits, funds and gold are worth. You type the values in; Rhythm never connects to a bank. Money, Spending holds what you spend, with a monthly budget for each category if you want.
    From your balances, income, bills and everyday spending, Rhythm works out the next 35 days and warns you before a bill comes up that you can't cover. "Safe to spend" on Home is the lowest point ahead, minus what you want to keep. If it looks wrong, update your balances first.`,
  ),
  p(
    'home-and-views',
    'Home, and the week, month and year views',
    'calendar, overview, month, week, year, history, dashboard, front page कैलेंडर, हफ्ता, महीना, साल, पूरा, देखना, होम calendar, hafta, mahina, saal, pura, dekhna',
    `Home shows what needs you now, most urgent first, each with the one thing to do about it, and a glance at the parts of Rhythm you use. On Today, the switch at the top shows a week, a month or a year: what got done each day, bills and birthdays on their dates, and how often each task got done.`,
  ),
  p(
    'privacy',
    'Who can see what',
    'diary, chats, wife see, पैसे कौन देख, paise kaun dekh, private, see, seen, visible, secret, data, husband, wife, family sees, shared, who reads निजी, गोपनीय, घरवाले, देख, दिखता, डेटा, कौन private, data, kaun dekh, dikhta, gharwale',
    `Only you see your Personal group, your workouts, your weight, your food log, your money and your chats with Rhythm. Everyone in a family group sees its tasks and who did them, its recipes, meal plan and shopping list. A bill in a family group is shared; what you spend is not. Someone who should be told when a task is late sees that task.`,
  ),
  p(
    'password-account',
    'Change a password, reset a forgotten one, or delete an account',
    'other devices, old phone, stolen, lost phone, forgot, forgotten, login, log in, log out, logout, sign in, locked out, close account, remove account, leave पासवर्ड, भूल गया, बदलना, खाता बंद, हटाना, लॉग आउट, लॉगिन password, bhool gaya, account band, delete, log out',
    `Rhythm can't do these from the app yet: there is no page to change or reset a password, to delete an account, or to sign out a phone you lost. Ask the person who runs your Rhythm server. To sign out on a device, use "Sign out" at the bottom of Settings.`,
  ),
  p(
    'ask-rhythm',
    'What Ask Rhythm can do',
    'you, assistant, chatbot, bot, AI, help, remember, memory, conversation, history, wrong answer, mistakes तुम, आप, सहायक, बातचीत, चैट, याद, मिटाना, मदद tum, aap, baat cheet, chat, yaad, madad',
    `Open it from the bar on Home or on Fitness, or with "Ask" in the menu on a larger screen. Ask Rhythm answers questions about your tasks, workouts and weight, helps when something in the app doesn't work, and prepares changes: a new task, a workout, a weight, a routine, a setting. Nothing changes until you tap the button on the card. It only sees what you can see yourself.
    It can't see food, recipes, groceries or money yet. It can be wrong, so read the card before you tap. If an answer is wrong, tap "Wrong answer?" under it: the question, the answer and what it looked up then go to the person who runs your Rhythm server. There is one chat at a time: "New chat" takes the place of the last one. A chat is deleted after 30 days without a message, or right away with "Delete this chat".`,
  ),
  p(
    'connect-ai-app',
    'Connect Claude or another AI app',
    'MCP, connector, address, URL, ChatGPT, Claude, integration, disconnect, remove access, permission, revoke क्लॉड, एआई, जोड़ना, हटाना, कनेक्ट claude, jodna, connect, hatana',
    `Rhythm can work inside AI apps that support MCP, such as Claude. In the app, add a custom connector with the address shown in Settings, Connected apps, then sign in to Rhythm and tap Allow. The app can then look things up for you. Changes it prepares wait in Ask Rhythm until you approve them.
    Settings, Connected apps lists the apps you connected. "Disconnect" ends an app's access straight away.`,
  ),
];
