import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { searchHelp, terms } from '../src/assistant/help.js';
import { helpPages } from '../src/scripts/catalog/help.js';

// Does the help search find the right page? Questions the way people ask them,
// with the page that answers them (or two, where either does). The assistant
// shows its model the best three, so a page further down might as well not be
// there. When somebody's question found nothing, add it here, and the words
// they used to the page.

const questions: [string, string[]][] = [
  ['reminder-missing', [
    "I didn't get a reminder for my tablet",
    'notifications have stopped coming',
    'मुझे रिमाइंडर नहीं मिला',
    'mujhe reminder nahi aaya',
    'My reminders used to work and now nothing',
    'The app stays silent when the milk chore is overdue',
  ]],
  ['reminder-missing|turn-on-notifications', [
    'Why did my phone not show the notification?',
    'I never hear a sound when a task is late',
    'रिमाइंडर की आवाज़ नहीं आती',
  ]],
  ['turn-on-notifications', [
    'How do I switch on notifications?',
    "It says this browser doesn't support push notifications",
    'I pressed Block by accident when it asked about notifications',
    'नोटिफिकेशन कैसे चालू करूँ?',
    'phone par notification kaise chalu kare',
    'new phone, how do I get the alerts there too',
    'नए फ़ोन पर सूचनाएँ चाहिए',
    'turn off all notifications at night',
  ]],
  ['turn-on-notifications|install-on-phone', [
    "Safari doesn't ask me for permission",
  ]],
  ['install-on-phone', [
    'Can I get Rhythm as an app on my phone?',
    'How do I put it on my home screen?',
    'Is there an app in the App Store?',
    'फ़ोन में ऐप कैसे डालूँ?',
    'app install kaise karu',
    'make an icon for rhythm on my iphone',
    'how to open rhythm without the browser',
  ]],
  ['install-on-phone|invite|turn-on-notifications', [
    'mummy ke phone me kaise chalega',
  ]],
  ['ntfy', [
    'What is ntfy?',
    'How do I set up the ntfy app?',
    'someone else got hold of my ntfy topic',
    'ntfy ऐप कैसे लगाएँ?',
    'What does the topic mean in ntfy?',
  ]],
  ['reminder-times', [
    'How long does it wait before reminding me?',
    'Can it tell me when Papa forgets his medicine?',
    'How long is snooze?',
    'I want a reminder exactly at the time, not later',
    'अगर पापा दवा न लें तो मुझे कैसे पता चलेगा?',
    'reminder kitne minute baad aata hai',
    'Can my wife be told if I skip my pills?',
    'give me more time before it nags me',
    'Can I snooze for an hour?',
    'दवा छूट गई तो किसको पता चलेगा',
  ]],
  ['webhooks', [
    'Can reminders go to Slack?',
    'connect to Home Assistant',
    'send to discord',
    'post reminders in our Slack channel',
    'trigger my smart lights when something is late',
  ]],
  ['add-task', [
    'How do I add a new task?',
    'How do I change the time of a task?',
    'नया काम कैसे जोड़ूँ?',
    'naya task kaise banaye',
    'rename a task',
    'where is the button for a new chore',
    'assign a chore to Papa',
    'पापा को काम देना है',
  ]],
  ['add-task|family-groups', [
    'Where can I make a chore for everyone?',
  ]],
  ['repeats', [
    'Can a task repeat every two weeks?',
    'bedsheets every 10 days after I last did it',
    'what happens with a monthly task on the 31st in February',
    'What happens if I miss a daily task?',
    'हर महीने दोहराने वाला काम',
    'can something happen only on Mondays and Thursdays',
    'birthday every year',
    'water plants every third day',
  ]],
  ['repeats|add-task|reminder-times', [
    'हर सोमवार को याद दिलाना',
  ]],
  ['tick-off', [
    'I ticked the wrong thing, how do I undo it?',
    'I forgot to tick something off yesterday',
    'How do I mark something as done?',
    'ग़लती से टिक हो गया, वापस कैसे करूँ?',
    'kal ka kaam tick karna bhool gaya',
    'fill in Sunday, I did the dishes then',
    'oops I marked the wrong one',
    'untick breakfast',
  ]],
  ['pause-delete', [
    "We're on holiday next week, can I stop the reminders?",
    'How do I get rid of a task?',
    'Can I bring back a deleted task?',
    'काम कैसे हटाऊँ?',
    'task band kaise kare kuch din ke liye',
    'hide a task for a month without losing it',
    'erase a task for good',
    'टास्क कुछ दिन रोकना है',
    'galti se delete ho gaya task',
    'stop the gym task while my knee heals',
    'chhutti par ja rahe hain, reminders rok do',
  ]],
  ['ticks-itself', [
    'Can the gym task tick itself off when I work out?',
    'Why is lunch already ticked?',
    'automatic tick',
    'काम अपने आप टिक कैसे हो जाता है?',
    'should I tick off Gym if I already logged the workout?',
    'Does logging my weight tick Weigh in?',
  ]],
  ['family-groups', [
    'How do I share chores with my wife?',
    'How do I add my child who has no phone?',
    "What's the difference between a member and an admin?",
    'परिवार का ग्रुप कैसे बनाऊँ?',
    'family group kaise banaye',
    "start a group for my parents' house",
    'my daughter is 6 and has no account',
    'make someone an admin',
  ]],
  ['invite', [
    'How can my mother join?',
    "The invitation link doesn't work any more",
    'How do I give my son his own login?',
    'link kaise bheju',
    'send my brother a link',
    'how many people can use the invite link',
    'माँ के लिए अकाउंट कैसे बनाऊँ?',
    'my link expired',
  ]],
  ['invite|family-groups', [
    'मम्मी को कैसे जोड़ूँ?',
  ]],
  ['appearance', [
    'The letters are too small',
    'Is there a dark mode?',
    'Change the language to Hindi',
    'Make it look fun for my kid',
    'अक्षर बड़े कैसे करूँ?',
    'bhasha kaise badle',
    "my father can't read this, it's tiny",
    'black background',
    'लिखावट बहुत छोटी है',
    'अंग्रेज़ी में वापस कैसे जाऊँ',
    'change it back to English',
  ]],
  ['time-zone', [
    'I moved to Dubai, my reminders come at the wrong hour',
    'How do I change my name?',
    'मेरा नाम कैसे बदलूँ?',
    'The clock is two hours off since I travelled',
    'different time zone for my parents',
  ]],
  ['workouts', [
    'How do I log a workout?',
    'What is a routine?',
    'How do I add my own exercise?',
    'कसरत कैसे लिखूँ?',
    'gym ka routine kaise banau',
    'start a push day',
    'it keeps suggesting 2.5 kg more, why',
    'kasrat ka record kahan dikhega',
    'save this workout so I can repeat it',
    'जिम का रिकॉर्ड',
  ]],
  ['workouts|weight', [
    'Can I use pounds?',
  ]],
  ['weight', [
    'Why is the number different from my scale?',
    "Why can't I set 45 kg as my goal?",
    'How do I correct a weight I typed wrong?',
    'वज़न कैसे दर्ज करूँ?',
    'wazan ka goal kaise set kare',
    'I weighed myself twice today',
    'Is losing 2 kg a week OK?',
    'वज़न का लक्ष्य बदलना है',
    "what's a healthy weight for me",
  ]],
  ['food-log', [
    'How do I log what I ate?',
    "The food I ate isn't in the list",
    'Where do I set my calories?',
    'खाना कैसे लिखूँ?',
    'protein ka goal kahan hai',
    'log a banana',
    'set 120 g protein a day',
    'आज का नाश्ता कहाँ लिखूँ',
    'how many calories did I set',
  ]],
  ['food-log|tick-off', [
    'kal ka khana likhna bhool gaya',
  ]],
  ['meal-plan', [
    'How does the shopping list work?',
    'How do I add a recipe?',
    "Why isn't salt on the grocery list?",
    'किराने की लिस्ट कहाँ है?',
    'kharidari ki list',
    'what do we need from the supermarket',
    'plan dinners for next week',
    'सब्ज़ी की सूची',
    'we already have oil at home, take it off the list',
  ]],
  ['bills', [
    'How do I pay a bill early?',
    'My electricity bill changed, where do I change the amount?',
    'बिल कैसे जोड़ूँ?',
    'bijli ka bill kahan dale',
    'mark the rent as paid',
    'pay the rent two weeks early',
  ]],
  ['bills|tick-off', [
    'बिजली का बिल भर दिया, कहाँ टिक करूँ?',
  ]],
  ['money', [
    'What does safe to spend mean?',
    'Does Rhythm connect to my bank?',
    'How do I set a budget?',
    'बजट कैसे बनाऊँ?',
    'why does it warn me about money before a bill',
    'add my savings account',
    'kharcha kitna hua is mahine',
    'track what gold is worth',
  ]],
  ['home-and-views', [
    'How can I see the whole month?',
    'What is on the Home page?',
    'पूरे हफ़्ते का कैसे देखूँ?',
    'see the whole year at once',
    'which tasks did we miss this month',
  ]],
  ['privacy', [
    'Can my husband see what I weigh?',
    'Who sees my money?',
    'क्या घरवाले मेरा वज़न देख सकते हैं?',
    'mera data kaun dekh sakta hai',
    'does my wife see my chats',
    'is my food diary private',
    'मेरे पैसे कौन देख सकता है?',
    'can Papa see my personal tasks',
  ]],
  ['password-account', [
    'I forgot my password',
    'How do I delete my account?',
    'How do I log out?',
    'पासवर्ड भूल गया',
    'password bhool gaya',
    'reset password',
    'sign out on my old phone',
    'someone stole my phone',
    'मेरा फ़ोन खो गया',
  ]],
  ['ask-rhythm', [
    'What can you do?',
    'Do you remember what I said last week?',
    'How do I delete this conversation?',
    'तुम क्या कर सकते हो?',
    'are your answers always right?',
    'how long do you keep this chat',
  ]],
  ['connect-ai-app', [
    'Can I use Rhythm inside Claude?',
    'MCP address',
    "How do I remove Claude's access?",
    'Claude se kaise jode',
    'connect ChatGPT',
    'stop Claude from seeing my tasks',
    'add rhythm to claude code',
  ]],
  ['connect-ai-app|privacy', [
    'kya claude mera data dekh sakta hai',
  ]],
];

const found = (question: string, pages: string) => searchHelp(question).some((p) => pages.split('|').includes(p.slug));

describe('the help search', () => {
  it('finds the right page for at least 95 of 100 questions, Hindi included', () => {
    const all = questions.flatMap(([pages, asked]) => asked.map((q) => ({ q, pages, hindi: /[\u0900-\u097F]/.test(q) })));
    for (const group of [all, all.filter((x) => x.hindi)]) {
      const missed = group.filter((x) => !found(x.q, x.pages));
      assert.ok(missed.length <= group.length * 0.05, `${missed.length} of ${group.length} missed: ${missed.map((x) => `"${x.q}" (${x.pages})`).join(', ')}`);
    }
  });

  it('asks about every page', () => {
    const asked = new Set(questions.flatMap(([pages]) => pages.split('|')));
    assert.deepEqual(helpPages.map((p) => p.slug).filter((slug) => !asked.has(slug)), []);
  });

  it('finds a page by its own title, for a model that picks from the list', () => {
    for (const page of helpPages) assert.equal(searchHelp(page.title)[0]!.slug, page.slug, page.title);
  });

  it('finds nothing rather than anything for words that say nothing', () => {
    assert.deepEqual(searchHelp('how do I do this?'), []);
    assert.deepEqual(searchHelp('???'), []);
    assert.deepEqual(searchHelp('quantum chromodynamics'), []);
  });

  it('reads one word in many forms', () => {
    assert.equal(new Set(['reminder', 'Reminders', 'reminding', 'remind'].flatMap(terms)).size, 1);
    assert.equal(new Set(['वज़न', 'वजन'].flatMap(terms)).size, 1);
    assert.equal(new Set(['हटाना', 'हटाऊँ', 'हटाओ'].flatMap(terms)).size, 1);
  });
});
