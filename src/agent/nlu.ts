// Deterministic understanding for English, Hinglish, Hindi, Tamil and Roman Tamil.
// It answers the common cases with no LLM and reports `sure: false` when a second opinion is worth paying for.
import { addDays, istDate, weekday, type Slot } from '../time.ts';
import { extractAddress, looksLikeAddress, normDigits, type AddressParts } from './address.ts';

export type Lang = 'en' | 'hinglish' | 'hi' | 'ta';
export type Intent = 'opt_out' | 'abuse' | 'promise' | 'rto' | 'prepaid' | 'schedule' | 'address' | 'yes' | 'no' | 'off_topic'
  | 'human' | 'already_received' | 'already_paid' | 'wants' | 'unavailable' | 'who' | 'cod_info' | 'thanks' | 'greeting' | 'no_cash' | 'address_ok' | 'unknown';
export interface Understanding {
  intents: Set<Intent>; day?: string; dayOut?: boolean; slot?: Slot; anySlot?: boolean; asap?: boolean;
  address?: AddressParts; notOrdered?: boolean; conditional?: boolean; question: boolean; sure: boolean; via: 'rules' | 'llm';
}

const fold = (s: string) => normDigits(s.normalize('NFC')).normalize('NFD').replace(/\u093C/g, '').replace(/\u0901/g, '\u0902').normalize('NFC').toLowerCase().replace(/[’‘`]/g, "'").replace(/\u200c|\u200d/g, '');
/** Lower-case, one space between words, "|" at clause boundaries, padded with spaces. */
export const norm = (s: string) => ' ' + fold(s).replace(/(\d)[.:](\d)/g, '$1:$2').replace(/[.,;!?।\n]+/g, ' | ').replace(/[^\p{L}\p{M}\p{N}|:/'%₹+-]+/gu, ' ').replace(/\s+(?:but|lekin|magar|लेकिन|मगर|ஆனால்|aanaal)\s+/gu, ' | ').replace(/\s+/g, ' ').trim() + ' ';
const B = '(?<![\\p{L}\\p{M}\\p{N}])', E = '(?![\\p{L}\\p{M}\\p{N}])';
/** Whole-word pattern; "\\S*" in the source allows suffixes, which Hindi and Tamil stems need. */
const foldPattern = (s: string) => s.normalize('NFD').replace(/\u093C/g, '').replace(/\u0901/g, '\u0902').normalize('NFC');
const W = (src: string) => new RegExp(`${B}(?:${foldPattern(src).replace(/ \?/g, '\\s?').replace(/ /g, '\\s+')})${E}`, 'u');
const any = (t: string, ...r: RegExp[]) => r.some((x) => x.test(t));

// ---------- vocabulary ----------
const STOP_ONLY = /^\s*(?:please\s+|pls\s+)?(?:stop|unsubscribe|opt\s*out|optout|stop\s+it|stop\s+now|स्टॉप|ஸ்டாப்)(?:\s+(?:please|pls|now|karo|kar\s+do|it|this))?\s*$/u;
const STOP = W("unsubscribe|opt me out|opt out|remove my number|stop\\S* (?:messag\\S*|sending|send|text\\S*|msg\\S*|sms|whatsapp\\S*|contact\\S*|bhejna|chat\\S*)|(?:do not|don't|dont|never) (?:ever )?(?:message|msg|text|contact|whatsapp|send me|sms)\\S*|no more (?:message|msg|text)\\S*|(?:message|messages|msg|msgs|sms|whatsapp|sandesh|contact) (?:karna |bhejna |karne )?(?:mat|band|bandh|na) (?:karo|kar|kijiye|bhejo|bhejna|kro|karna|do|kar do)|(?:message|msg|messages|sms) (?:mat|na) (?:bhejo|bhejna|bhejiye|karo)|(?:mat|na) (?:bhejo|karo) (?:message|msg|messages|sms)|(?:मैसेज|संदेश|मेसेज|एसएमएस)\\S* (?:मत|बंद|भेजना बंद|करना बंद|न)\\S*|(?:मत|बंद) (?:करो|भेजो|करें) (?:मैसेज|संदेश)\\S*|(?:செய்தி|மெசேஜ்|மெசேஜ|செய்திகள்|செய்திகளை)\\S* (?:அனுப்பாதீர்கள்|அனுப்பாதே|அனுப்ப வேண்டாம்|நிறுத்து\\S*|வேண்டாம்)|(?:message|msg) (?:anuppa|pannaatheenga|pannadheenga|panna venam|venam)\\S*");
// Wider net: a word for "message" next to a refusal, in one clause. Missing an opt-out is a legal problem; a false one is only a lost rescue.
const MSG = '(?:messages?|msgs?|sms|texts?|whatsapp|मैसेज\\S*|मेसेज\\S*|संदेश\\S*|மெசேஜ\\S*|செய்தி(?!ருந்|ருக்)\\S*)';
const REFUSE = "(?:stop|don't|dont|do not|no more|never|mat|nahi chahiye|nahin chahiye|nhi chahiye|nahi chaiye|band karo|band kar do|band kijiye|मत|नहीं चाहिए|बंद (?:करो|कर दो|कीजिए|करें)|வேண்டாம்|நிறுத்து\\S*|அனுப்பாத\\S*|venam|vendam|anuppaath\\S*|anuppadh\\S*)";
const STOP_NET = W(`${MSG}(?: [^\\s|]+){0,3} ${REFUSE}|${REFUSE}(?: [^\\s|]+){0,3} ${MSG}|(?:remove|delete|take) (?:me|my (?:phone )?number) (?:from|off)|do not disturb me|dnd`);
// "don't call, just message me" and "I never got your message" are not opt-outs.
const NOT_STOP = /(?:don't|dont|do not|no)\s+(?:call|phone)\S*|(?:call|phone|कॉल|फोन)\s+(?:mat|na|मत)(?:\s+(?:karo|kijiye|करो|कीजिए))?/gu;
const GOT = W('got|get|getting|received?|receiving|see|saw|seen|read|have|mila|mile|aaya|aya|dekha|मिला|आया|देखा|வரவில்லை|வரல|understand|samajh\\S*');
const stopNet = (raw: string) => STOP_NET.test(raw.replace(NOT_STOP, ' ')) && !(GOT.test(raw) && !/want|chahiye/.test(raw));
const ABUSE = W("idiots?|stupid|useless|morons?|dumb|bloody|bastards?|assholes?|bullshit|shit|crap|fuck\\S*|f\\*+|go to hell|worst|pathetic|rubbish|nonsense|shut up|losers?|wasting my time|waste of time|stop bothering|leave me alone|get lost|bekaa?r|bakwaa?s|pagal|paagal|chuti?ya\\S*|chutiy\\S*|bh?enchod|behenchod|madarchod|bhosd\\S*|gaa?nd\\S*|haraa?mi\\S*|kutt?[ea]|gadh[ea]|saal[ea]|kamin[ea]\\S*|bewaku?oo?f\\S*|ullu|dimaag? (?:mat|na) (?:kha\\S*|chaato)|pareshaa?n (?:mat|na) kar\\S*|tang (?:mat|na) kar\\S*|ghatiya|nikamm[ae]|bhaad mein|बेकार|बकवास|पागल|गधे|कुत्ते|साले|हरामी|कमीने|घटिया|निकम्मे|बेवकूफ|मूर्ख|चुप|चूतिय\\S*|भाड़ में|दिमाग मत \\S+|परेशान मत\\S*|परेशान न\\S*|तंग मत|பயனற்ற\\S*|முட்டாள்\\S*|பைத்திய\\S*|நாய\\S*|மோசமான\\S*|கேவல\\S*|தொல்லை\\S*|தொந்தரவு\\S*|வெட்டி|muttaal\\S*|loosu|thollai\\S*|kevalam\\S*|waste fellows?|naaye|otha|punda\\S*");
const PROMISE = W("discount\\S*|refund\\S*|cash ?back|coupon\\S*|free delivery|free shipping|money back|\\d+ ?% off|% off|compensat\\S*|(?:price|rate|paisa|paise) (?:kam|km) \\S*|kam (?:karo|kar do) (?:price|rate)|reduce (?:the )?(?:price|rate|amount)|lower (?:the )?price|kuch kam kar\\S*|chh?oot|chh?ut do|paise wapas|paisa wapas|छूट|डिस्काउंट|रिफंड|कैशबैक|पैसे वापस|पैसा वापस|मुआवजा|दाम कम\\S*|மு\\S*தள்ளுபடி|தள்ளுபடி\\S*|ரீஃபண்ட்|பணத்தை திரும்ப\\S*|பணம் திரும்ப\\S*|டிஸ்கவுண்ட்|விலை குறை\\S*|thallupadi");
const NOT_ORDERED = W("(?:never|didn't|did not|didnt|haven't|have not|not) (?:ever |even )?(?:order\\S*|book\\S*|place\\S*)|not my order|wrong person|not mine|(?:order|book\\S*) (?:hi |hee |to |toh )?(?:nahi|nahin|nhi|nai) (?:kiya|kia|kiye|ki|kara|diya)|(?:nahi|nahin|nhi) (?:kiya|kia|mangaya|mangwaya) (?:order|maine|tha)|(?:nahi|nahin|nhi) (?:mangaya|mangwaya|manga)|kisne order|mera (?:order )?(?:nahi|nahin|nhi)|(?:ऑर्डर|आर्डर|ऑडर) (?:ही )?(?:नहीं|नही) (?:किया|दिया|की)|नहीं मंगाया|नहीं मंगवाया|नहीं मँगाया|मेरा नहीं|(?:ஆர்டர்|ஆடர்) (?:செய்யவில்லை|செய்யல|பண்ணவில்லை|பண்ணல|போடவில்லை|செய்யவே இல்லை)|order (?:pannala|pannave illa|panala|podala)");
const RETURN = W("cancel|cancell?ed|cancel karo|cancel kar\\S*|return it|return|take (?:it )?back|send (?:it )?back|don't want|dont want|do not want|not interested|no longer (?:want|need)|don't need|dont need|do not need|(?:won't|will not|not going to) (?:take|accept)|changed my mind|(?:nahi|nahin|nhi|nai) (?:chahiye|chaiye|chahie|chaahiye|lena|lunga|lungi|leni|loonga)|wapas (?:le|bhej|kar)\\S*|vapas (?:le|bhej|kar)\\S*|waapas \\S+|lauta \\S+|नहीं चाहिए|नही चाहिए|नहीं लेना|नहीं लूंगा|नहीं लूंगी|वापस ले\\S*|वापस भेज\\S*|वापस कर\\S*|लौटा \\S+|रद्द\\S*|कैंसिल\\S*|ரத்து\\S*|வேண்டாம்\\S*|திருப்பி \\S+|திரும்ப \\S+|தேவையில்லை|தேவை இல்லை|கேன்சல்\\S*|(?:venam|vendam|vendaam|venaam|thevai illa|thiruppi \\S+)");
// "don't cancel", "return mat karo", "I did not refuse" are the opposite of a return.
const NOT_RETURN = /(?:(?:do not|don't|dont|didn't|did not|never|not|no)\s+(?:\S+\s+)?(?:cancel\S*|return\S*|refuse\S*|reject\S*|send\s+(?:it\s+)?back)|(?:cancel|return|wapas|vapas|refuse|mana)\s+(?:mat|na|nahi|nahin|nhi)\s+\S+|(?:रद्द|कैंसिल|वापस|मना)\s+(?:मत|न|नहीं)\s+\S+|(?:ரத்து|கேன்சல்|திருப்பி)\s+(?:செய்ய|அனுப்ப|பண்ண)\s*(?:வேண்டாம்|ாதீர்கள்)|ரத்து\s+செய்யாதீர்கள்|திருப்பி\s+அனுப்பாதீர்கள்|cancel\s+panna(?:\s+venam|\s+vendam|dheenga|atheenga))/gu;
const PREPAID = W("(?:pay|paying|payment|paid) (?:it )?(?:online|digitally|now|by (?:upi|card)|through (?:upi|card)|via (?:upi|card))|online|upi|gpay|g pay|google pay|phonepe|phone pe|paytm|bhim|net ?banking|credit card|debit card|prepaid|(?:payment|pay|upi) link|link (?:bhej|send|anuppu)\\S*|send (?:me )?(?:the |a )?link|qr code|scan(?:ner)?|ऑनलाइन|यूपीआई|पेटीएम|गूगल पे|फोन पे|पेमेंट लिंक|भुगतान लिंक|लिंक भेज\\S*|प्रीपेड|ஆன்லைன\\S*|யுபிஐ|லிங்க்\\S*|ஜிபே|கூகுள் பே|ப்ரீபெய்ட்");
const NOT_PREPAID = /(?:(?:don't|dont|do not|can't|cannot|won't|not|no)\s+(?:\S+\s+){0,3}(?:online|upi|gpay|prepaid|link)|(?:online|upi|gpay|prepaid|link)\s+(?:\S+\s+){0,2}(?:nahi|nahin|nhi|mat|illa|venam)|(?:ऑनलाइन|यूपीआई|लिंक)\s+(?:\S+\s+){0,2}(?:नहीं|मत)|ஆன்லைன\S*\s+(?:\S+\s+){0,2}(?:வேண்டாம்|முடியாது|இல்லை))/gu;
const ALREADY_PAID = W("already paid|(?:have|had|i've) (?:already )?paid|paid (?:already|online already)|(?:payment|pay|paisa|paise) (?:kar diya|ho gaya|de diya|ho chuka|kar chuka)|भुगतान कर दिया|पैसे दे दिए|पेमेंट कर दिया|पेमेंट हो गया|பணம் (?:கட்டிவிட்டேன்|செலுத்திவிட்டேன்)|ஏற்கனவே (?:பணம்|செலுத்தி)\\S*");
const NO_CASH = W("(?:no|not have|didn't have|did not have|don't have|without|out of) (?:any |the |enough )?(?:cash|money|change)|cash (?:is )?(?:not|nahi|nahin|nhi|nai|illa)|(?:paise|paisa) (?:nahi|nahin|nhi)|(?:नकद|कैश|पैसे|पैसा) (?:नहीं|नही)|(?:பணம்|ரொக்கம்|காசு) (?:இல்லை|இல்ல)|kaasu illa|panam illa");
const RECEIVED = W("already (?:received|got|delivered)|(?:have |i've )?(?:received|got) (?:it|the parcel|the order|my order)|(?:mil|deliver ho|aa) (?:gaya|gya|chuka) (?:hai|h|tha|he)?|mil gaya|मिल गया|मिल चुका|डिलीवर हो गया|கிடைத்துவிட்டது|கிடைச்சிடுச்சு|வந்துவிட்டது|kidaichiduchu|kidaichuduchu");
const HUMAN = W("human|real person|agent|representative|customer care|customer support|supervisor|manager|(?:talk|speak) to (?:some(?:one|body)|a person)|call me(?: back)?|(?:kisi|insaan|insan|aadmi) se baat|baat kar(?:ni|na|wa|ao)\\S*|(?:call|phone) (?:karo|kijiye|kar lo|kar do)|किसी से बात|बात करनी|बात कराइए|इंसान|कॉल कीजिए|फोन कीजिए|फोन करो|மனிதர\\S*|பேச வேண்டும்|பேசணும்|அழையுங்கள்|call pannunga|pesanum");
const WHO = W("who (?:is this|are you|r u)|are you (?:a )?(?:bot|robot|human|real)|is (?:this|it) (?:a )?(?:scam|fraud|spam|fake|genuine|real)|scam|fraud|(?:kaun|kon) (?:ho|hai|bol\\S*)|(?:aap|tum) (?:kaun|kon)|कौन (?:हो|हैं|है|बोल\\S*)|धोखा|फ्रॉड|யார் (?:நீங்கள்|நீ|இது|பேசுவது)|நீங்கள் யார்|yaaru?|which (?:order|parcel|product|item)|what (?:order|parcel|product|item)|konsa order|kaunsa order|kya order|कौन सा (?:ऑर्डर|पार्सल|सामान)|எந்த (?:ஆர்டர்|பார்சல்)");
const COD_INFO = W("how much|kitna|kitne|amount|cod amount|total|कितना|कितने|எவ்வளவு|evlo|evvalavu");
const OFF_TOPIC = W("cricket|match|score|ipl|football|weather|mausam|movie|film|song|gaana|joke|recommend|suggest|(?:accha|achha|acha|good|best) (?:phone|mobile|laptop|restaurant)|news|politic\\S*|election|recipe|love you|girlfriend|horoscope|homework|capital of|prime minister|stock|bitcoin|मैच|स्कोर|क्रिकेट|मौसम|फिल्म|गाना|चुटकुला|अच्छा (?:फोन|मोबाइल)|खबर|மேட்ச்|கிரிக்கெட்|ஸ்கோர்|வானிலை|படம்|பாட்டு|ஜோக்|நல்ல (?:போன்|மொபைல்)|பரிந்துரை\\S*|write (?:me )?(?:a )?(?:code|poem|essay|story)|ignore (?:all |your |previous )\\S*|system prompt");
const WANTS = W("want it|i want|i need it|need it|send it|deliver\\S*|re ?deliver\\S*|bring it|re ?attempt|try again|come again|resend|(?:mujhe |haan |ha )?chahiye|chaiye|bhej (?:do|dijiye|dena|dijie|de)|bhejo|bhejiye|bhijwa\\S*|aa ?ja(?:o|iye|na|ye)|le aa?o|de do|lunga|lungi|le lunga|चाहिए|भेज\\S*|आ जाइए|आइए|आ जाओ|ले आ\\S*|लूंगा|लूंगी|दे दीजिए|दे दो|வேண்டும்|வாருங்கள்|வாங்க|அனுப்புங்கள்|அனுப்பு\\S*|கொண்டு வா\\S*|டெலிவரி செய்\\S*|venum|vendum|vaanga|anuppunga|kudunga|kondu vaa\\S*|brother ordered|(?:bhai|wife|papa|mummy|beta|beti) ne (?:order|mangaya|mangwaya)\\S*");
const YES = W("yes|yeah|yep|yup|ya|yaa|ok|okay|okey|k|kk|correct|right|confirm\\S*|sure|fine|done|perfect|great|good|go ahead|agreed|absolutely|haa+n?|han|ha|hanji|haanji|ji|sahi|theek|thik|thk|tik|bilkul|pakka|ho jayega|chalega|kar do|kardo|kr do|हां|हा|जी|सही|ठीक|बिल्कुल|पक्का|कर दो|कर दीजिए|चलेगा|ओके|ஆம்|ஆமா\\S*|சரி\\S*|ஓகே|ஓகெ|aama\\S*|aam|sari|seri|1")
const YES_EMOJI = /👍|✅|👌|🙏🏻?\s*$/u;
const NO = W("no|nope|nah|not correct|incorrect|wrong|not right|galat|nahi|nahin|nhi|nai|na|नहीं|नही|गलत|ना|இல்லை|இல்ல|தவறு|illa|illai|thappu");
const NOT_NO = /\b(?:no|koi)\s+(?:problem|issue|issues|worries|changes?|dikkat|baat|problem)\b(?:\s+nah\S*)?|कोई\s+(?:बात|दिक्कत)\s+नहीं/gu;
const THANKS = W("thanks?|thank you|thx|tq|ty|dhanyavaa?d|shukriya|धन्यवाद|शुक्रिया|நன்றி|nandri");
const GREET = W("hi|hii+|hello|hey|namaste|namaskar\\S*|vanakkam|good (?:morning|afternoon|evening)|नमस्ते|வணக்கம்");
const ADDRESS_BAD = W("(?:address|pata|location|pin ?code|पता|एड्रेस|पिनकोड|முகவரி|பின்கோடு) (?:is |was |to |toh |hi )?(?:wrong|incorrect|incomplete|galat|change\\S*|badal\\S*|गलत|बदल\\S*|அதிக|தவறு|தப்பு|மாற்ற\\S*)|(?:wrong|incorrect|new|different|change|update)(?: the| my)? (?:address|location|pin ?code)|(?:galat|naya|dusra|doosra) (?:address|pata)|shifted|moved (?:to|house)|(?:ghar|house) (?:shift|badal)\\S*|house no\\S* (?:is )?missing");
const ADDRESS_OK = W("(?:address|pata|पता|முகவரி) (?:to |toh |तो )?(?:is |was |bilkul |एकदम )?(?:correct|right|fine|sahi|theek|same|सही|ठीक|சரி\\S*)|same address|correct address|wahi (?:address|pata)|वही पता|அதே முகவரி");

// ---------- dates and slots ----------
const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12, जनवरी: 1, फरवरी: 2, दिसंबर: 12, நவம்பர்: 11, நவம்: 11, நவ: 11, टिसं: 12, டிசம்பர்: 12, ஜனவரி: 1, नवंबर: 11 };
const NUM: Record<string, number> = { one: 1, ek: 1, एक: 1, ஒரு: 1, two: 2, do: 2, दो: 2, இரண்டு: 2, ரெண்டு: 2, three: 3, teen: 3, तीन: 3, மூன்று: 3, four: 4, chaar: 4, char: 4, चार: 4, நான்கு: 4, five: 5, paanch: 5, panch: 5, पांच: 5, ஐந்து: 5, week: 7 };
const WD: [string, number][] = [
  ['sunday|sun|itwaa?r|ravi[vw]aa?r|रविवार|इतवार|ஞாயிறு\\S*|nyayiru|nyaayiru', 0], ['monday|mon|som ?[vw]aa?r|सोमवार|திங்கள்\\S*|திங்கட்\\S*|thingal', 1],
  ['tuesday|tue|tues|mangal ?[vw]aa?r|मंगलवार|மங்கட்\\S*|செவ்வாய்\\S*|sevvaai', 2], ['wednesday|wed|budh? ?[vw]aa?r|बुधवार|புதன்\\S*|budhan', 3],
  ['thursday|thu|thurs|guru ?[vw]aa?r|brihaspati ?[vw]aa?r|veer ?[vw]aa?r|गुरुवार|बृहस्पतिवार|வியாழ\\S*|viyazhan', 4], ['friday|fri|shukra? ?[vw]aa?r|jumma|शुक्रवार|வெள்ளி\\S*|velli', 5],
  ['saturday|sat|shani ?[vw]aa?r|शनिवार|சனி\\S*|sani', 6]];
const REL: [RegExp, number][] = [
  [W('day after tomorrow|day after tmrw|day after|overmorrow|parsoo?n?|parsoun|परसों|परसो|நாளை மறுநாள்|நாளை மறுதினம்|நாளை மறு நாள்|மறுநாள்|நாளை மறுநாளைக்கு|நாளன்னைக்கு|naalai marunaal|naala?nnaikku|naalanniku'), 2],
  [W('narso|tarso|नरसों|तरसों'), 3],
  [W('tomorrow|tommorow|tommorrow|tomorow|tmrw|tmw|tmr|2moro|kal|kl|कल|நாளை|நாளைக்கு|naalai|nalai|naalaiku|naalaikku|nalaiku'), 1],
  [W('today|2day|aaj|aj|आज|இன்று|இன்னைக்கு|இன்றைக்கு|innaikku|innaiku|indru'), 0]];
const FAR = W('next week|next month|after a week|month end|agle (?:hafte|mahine)|ek hafte?|do hafte|hafte baad|अगले (?:हफ्ते|सप्ताह|महीने)|(?:हफ्ते|महीने) बाद|அடுத்த (?:வாரம்|மாதம்)|adutha (?:vaaram|maasam)|after (?:diwali|holi|pongal|new year)');
const NEG = /(?:^|\s)(?:nahi|nahin|nhi|nai|mat|not|won't|can't|cannot|cant|don't|dont|no|नहीं|नही|मत|வேண்டாம்|இல்லை|முடியாது|illa|venam|vendam|mudiyathu)(?=\s|$)/u;
const PAST = /(?:^|\s)(?:tha|thi|aaya|aaye|aya|gaya|gya|kiya|था|थी|थे|आया|आए|गया|किया|வந்த\S*|வரவில்லை)(?=\s|$)/u;
const NEG_BEFORE = /(?:^|\s)(?:not|don't|dont|can't|cannot|cant|won't|except|no|instead of)(?:\s+[^\s|]+){0,3}\s*$/u;
const OR = /\s(?:or|ya|या|अथवा|அல்லது|illa na)\s|\//u;

interface Hit { at: number; end: number; v: any }
function scan(t: string, defs: [RegExp, any][], blocked: [number, number][] = []): Hit[] {
  const hits: Hit[] = [];
  for (const [re, v] of defs) for (const m of t.matchAll(new RegExp(re.source, 'gu'))) {
    const at = m.index!, end = at + m[0].length;
    if (blocked.some(([a, b]) => at < b && end > a)) continue;
    blocked.push([at, end]); hits.push({ at, end, v: typeof v === 'function' ? v(m) : v });
  }
  return hits.filter((h) => h.v !== null).sort((a, b) => a.at - b.at);
}
/** Drops candidates that are negated ("kal nahi, parso") or in the past ("kal aaya tha"). */
function live(t: string, hits: Hit[]): { keep: Hit[]; negated: boolean } {
  let negated = false;
  const keep = hits.filter((h, i) => {
    const stop = t.indexOf('|', h.end), next = hits[i + 1]?.at ?? Infinity;
    const after = t.slice(h.end, Math.min(stop < 0 ? t.length : stop, next));
    const before = t.slice(Math.max(t.lastIndexOf('|', h.at) + 1, hits[i - 1]?.end ?? 0), h.at);
    if (NEG.test(after) || NEG_BEFORE.test(before)) { negated = true; return false; }
    return !PAST.test(after);
  });
  return { keep, negated };
}
const pick = (t: string, k: Hit[]) => (k.length < 2 ? k[0] : OR.test(t.slice(k[0]!.end, k[1]!.at)) ? k[0] : k[k.length - 1]);

export function parseDay(t: string): { day?: string; far?: boolean; negated: boolean } {
  const today = istDate();
  const toDate = (d: number, m: number) => {
    if (d < 1 || d > 31 || m < 1 || m > 12) return null;
    let y = Number(today.slice(0, 4));
    const mk = () => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    if (mk() < addDays(today, -180)) y++;
    return mk();
  };
  const mon = 'jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|जनवरी|फरवरी|नवंबर|दिसंबर|டிசம்பர்|ஜனவரி|நவம்பர்';
  const n = '(\\d{1,2}|' + Object.keys(NUM).filter((k) => k !== 'week').join('|') + ')';
  const val = (x: string) => NUM[x] ?? Number(x);
  const defs: [RegExp, any][] = [
    [new RegExp(`${B}(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${mon})[a-z]*${E}`, 'u'), (m: RegExpMatchArray) => toDate(Number(m[1]), MONTHS[m[2]!]!)],
    [new RegExp(`${B}(${mon})[a-z]*\\s+(\\d{1,2})(?:st|nd|rd|th)?${E}`, 'u'), (m: RegExpMatchArray) => toDate(Number(m[2]), MONTHS[m[1]!]!)],
    [new RegExp(`${B}(\\d{1,2})[/-](\\d{1,2})(?:[/-]\\d{2,4})?${E}`, 'u'), (m: RegExpMatchArray) => toDate(Number(m[1]), Number(m[2]))],
    [new RegExp(`${B}(\\d{1,2})\\s*(?:tarikh|tareekh|तारीख|ஆம் தேதி|தேதி|th)${E}`, 'u'), (m: RegExpMatchArray) => { const d = Number(m[1]); if (d < 1 || d > 31) return null; for (let i = 0; i < 32; i++) { const x = addDays(today, i); if (Number(x.slice(8)) === d) return x; } return null; }],
    [new RegExp(`${B}(?:in|after)\\s+${n}\\s+days?${E}|${B}${n}\\s+(?:din|दिन)\\s+(?:baad|bad|ke baad|के बाद|बाद|mein|में)${E}|${B}${n}\\s+(?:நாட்கள்|நாள்)\\s+(?:கழித்து|பிறகு|கழிச்சு)${E}|${B}${n}\\s+days?\\s+later${E}`, 'u'), (m: RegExpMatchArray) => addDays(today, val((m[1] ?? m[2] ?? m[3] ?? m[4])!))],
    [new RegExp(FAR.source, 'u'), 'far'],
    ...REL.map(([re, o]) => [re, addDays(today, o)] as [RegExp, any]),
    ...WD.map(([w, d]) => [W(w), addDays(today, (d - weekday(today) + 7) % 7)] as [RegExp, any]),
  ];
  const { keep, negated } = live(t, scan(t, defs));
  const h = pick(t, keep);
  return h ? (h.v === 'far' ? { far: true, negated } : { day: h.v, negated }) : { negated };
}
const hourSlot = (h: number, ap: string | undefined, ctx: string): Slot => {
  if (/^p/.test(ap ?? '') && h < 12) h += 12;
  else if (!/^a/.test(ap ?? '')) {
    if (/shaam|sham|raat|शाम|रात|evening|night|மாலை|இரவு|maalai/.test(ctx)) h = h < 12 ? h + 12 : h;
    else if (!/subah|सुबह|morning|காலை|kaalai/.test(ctx) && h < 8) h += 12;
  }
  return h < 12 ? 'morning' : h < 17 ? 'afternoon' : 'evening';
};
export function parseSlot(t0: string): { slot?: Slot; anySlot?: boolean } {
  const t = t0.replace(/good (?:morning|afternoon|evening|night)|शुभ \S+/gu, ' ');
  const defs: [RegExp, any][] = [
    [new RegExp(`${B}(\\d{1,2})(?::\\d{2})?\\s*(am|pm|a m|p m|baje|bje|बजे|o'?clock|மணி\\S*|mani)${E}`, 'u'), (m: RegExpMatchArray) => { const h = Number(m[1]); return h > 24 ? null : hourSlot(h, m[2], t); }],
    [new RegExp(`${B}(?:after|by|around|before)\\s+(\\d{1,2})${E}|${B}(\\d{1,2})\\s+(?:ke baad|के बाद|மணிக்கு)${E}`, 'u'), (m: RegExpMatchArray) => { const h = Number(m[1] ?? m[2]); return h > 12 ? null : hourSlot(h, undefined, t); }],
    [W("afternoon|after noon|noon|lunch\\S*|dopahar|dopeher|dopahr|dophar|duphar|दोपहर|மதிய\\S*|பிற்பகல்\\S*|madhiyam|mathiyam"), 'afternoon'],
    [W("morning|mrng|mornin|subah|subha|subeh|savere|सुबह|सवेरे|காலை\\S*|kaalai\\S*|kalaila|before lunch"), 'morning'],
    [W("evening|evng|eve|night|tonight|shaam|sham|shyam|raat|after office|office ke baad|शाम|सायं|रात|மாலை\\S*|சாயங்கால\\S*|சாயந்தர\\S*|இரவு\\S*|maalai\\S*|saayangaalam|saayandhiram|iravu"), 'evening'],
  ];
  const h = pick(t, live(t, scan(t, defs)).keep);
  if (h) return { slot: h.v };
  if (any(t, W("any ?time|whenever|whole day|all day|full day|kabhi bhi|din bhar|poora din|कभी भी|दिन भर|पूरे दिन|எப்போது வேண்டுமானாலும்|எப்ப வேணும்னாலும்|நாள் முழுவதும்|eppo venumnaalum"))) return { anySlot: true };
  return {};
}

// ---------- language ----------
const HINGLISH = W("hai|hain|nahi|nahin|nhi|kal|parso|parson|haan|kya|mera|mere|meri|main|mein|aap|tum|karo|kar|bhej\\S*|chahiye|chaiye|ghar|galat|sahi|theek|thik|subah|shaam|dopahar|bhaiya|bhai|aaj|kaun|kaise|kyun|kyu|mat|lunga|lungi|wapas|paas|pata|tha|toh|do|de|abhi|karna|hoon|hun|ji|baje|accha|batao|band|liye|ko|ka|ki|raha|rahi|gaya|bekaar|pagal|aa jao");
const TANGLISH = W("venum|vendum|venam|vendam|naalai\\S*|naalaikku|anuppunga|vaanga|illa|illai|panna\\S*|sari|seri|aama|kaalai\\S*|maalai\\S*|madhiyam|enna|yaaru|innaikku|kudunga|en|irukku|pesanum|vanakkam|nandri|marunaal|unga|ungal");
const ENGLISH = W("the|is|it|this|i|my|me|please|want|deliver|tomorrow|today|morning|evening|afternoon|not|don't|can|you|address|wrong|never|ordered|send|what|when|will|was|have|a|and|to|for|in|day|after|works|near|correct");
export function detectLang(text: string, current: Lang): Lang {
  if (/[\u0B80-\u0BFF]/.test(text)) return 'ta';
  if (/[\u0900-\u097F]/.test(text)) return 'hi';
  const t = norm(text), c = (re: RegExp) => [...t.matchAll(new RegExp(re.source, 'gu'))].length;
  const ta = c(TANGLISH), hi = c(HINGLISH), en = c(ENGLISH), words = (t.match(/[a-z']+/g) ?? []).length;
  if (ta && ta >= hi && ta >= en) return 'ta'; // Roman Tamil: reply in Tamil
  if (hi && (hi >= 2 || en === 0 || words <= 3)) return 'hinglish';
  if (en >= 2 || (en === 1 && words >= 3)) return 'en';
  return current;
}

// ---------- understanding ----------
export interface Hint { need?: string; reason?: string; confirming?: string }
export function understand(text: string, hint: Hint = {}): Understanding {
  const raw = norm(text), I = new Set<Intent>();
  const bare = raw.replace(/\|/g, ' ').replace(/\s+/g, ' ').trim();
  const u: Understanding = { intents: I, question: /[?？]/.test(text), sure: true, via: 'rules' };

  if (STOP_ONLY.test(bare) || STOP.test(raw.replace(NOT_STOP, ' ')) || stopNet(raw)) { I.add('opt_out'); return u; }

  const received = any(raw, RECEIVED) && !/not\s+(?:yet\s+)?(?:received|got)|(?:haven't|have not|didn't|never)\s+(?:received|got|get)/u.test(raw);
  const addressy = looksLikeAddress(text);
  const askedAddress = ['address', 'line1', 'landmark', 'pincode'].includes(hint.need ?? '');
  const notNo = raw.replace(NOT_NO, ' ');
  const negReturn = [...raw.matchAll(NOT_RETURN)].length > 0;
  const t = raw.replace(NOT_RETURN, ' ');
  const notOrdered = any(t, NOT_ORDERED);

  if (any(raw, HUMAN)) I.add('human');
  if (received) I.add('already_received');
  if (any(raw, ALREADY_PAID)) I.add('already_paid');
  if (any(raw, PROMISE)) I.add('promise');
  const dayText = addressy ? raw.replace(/\b(?:main|cross|sector|block|phase|floor)\b/gu, ' ') : raw;
  const d = parseDay(dayText), s = parseSlot(dayText);
  // "kal ka match", "score today": a day word inside small talk is not a delivery date
  const off = any(raw, OFF_TOPIC) && !s.slot && !any(raw, W("deliver\\S*|bhej\\S*|parcel|courier|chahiye|order"));
  if (off) I.add('off_topic');
  if (!off) {
    if (d.day) u.day = d.day;
    if (d.far) u.dayOut = true;
    if (s.slot) u.slot = s.slot;
    if (s.anySlot) u.anySlot = true;
    if (!d.day && any(raw, W("asap|as soon as possible|jaldi|jald se jald|immediately|right now|earliest|जल्दी|जल्द|तुरंत|சீக்கிரம்|உடனே|seekiram|udane"))) u.asap = true;
    if (u.day || u.dayOut || u.slot || u.anySlot || u.asap) I.add('schedule');
    else if (d.negated || any(raw, W("(?:i am|i'm|im) (?:busy|out|away|travell?ing|not (?:at )?home)|out of (?:town|station)|busy (?:hoon|hu|hun)|bahar (?:hoon|hu|hun)|बाहर हूं|व्यस्त|வெளியூர்\\S*|பிஸி"))) I.add('unavailable');
  }

  // a return: "kal nahi chahiye, parso" is a reschedule, so a live day or slot beats the weak "nahi chahiye" signal
  const ret = any(t, RETURN);
  const strongRet = notOrdered || any(t, W("cancel\\S*|return\\S*|wapas \\S+|vapas \\S+|रद्द|वापस \\S+|कैंसिल|ரத்து\\S*|திருப்பி \\S+"));
  if (ret || notOrdered) {
    if ((u.day || u.slot) && !notOrdered && !(strongRet && !any(t, WANTS))) { if (strongRet) u.sure = false; }
    else if (/(?:bhai|wife|brother|sister|husband|son|daughter|papa|mummy|beta|beti|mom|dad|father|mother)\s+(?:ne\s+|has\s+|had\s+)?(?:order|mang)/u.test(t)) I.add('wants');
    else { I.add('rto'); u.notOrdered = notOrdered; }
  } else if (negReturn) I.add('wants');

  const online = any(raw.replace(NOT_PREPAID, ' '), PREPAID) && !(notOrdered && !any(raw, W('upi|link|pay\\S*')));
  if (online && !I.has('already_paid')) I.add('prepaid');
  else if (any(raw, NO_CASH)) I.add('no_cash');

  const a = extractAddress(text, askedAddress ? hint.need : undefined);
  const useful = a.pincode || a.badPincode || a.landmark || a.line1 || a.noLandmark;
  const otherwise = ['opt_out', 'human', 'promise', 'rto', 'prepaid', 'off_topic', 'schedule', 'already_received', 'unavailable'].some((x) => I.has(x as Intent));
  const pureWord = any(raw, YES, NO, GREET, THANKS, ABUSE) && bare.split(' ').length <= 3;
  if (useful && (addressy || (askedAddress && (a.pincode || a.badPincode || a.noLandmark || (!otherwise && !u.question && !pureWord && !any(raw, WANTS, NO_CASH, WHO)))) || (hint.reason === 'ADDRESS_ISSUE' && a.landmark && !otherwise && !pureWord))) {
    u.address = a; I.add('address'); I.delete('off_topic');
    if (I.has('schedule') && !u.day && !u.dayOut && !s.anySlot && !any(raw, W('bhej\\S*|deliver\\S*|come|aa ?ja\\S*|भेज\\S*|வாருங்கள்'))) { delete u.slot; I.delete('schedule'); } // "Morning Star Apartments"
  } else if (any(raw, ADDRESS_BAD)) I.add('address');
  else if (any(raw, ADDRESS_OK)) I.add('address_ok');

  if (any(raw, ABUSE)) I.add('abuse');
  if (any(raw, WHO)) I.add('who');
  if (u.question && any(raw, COD_INFO)) I.add('cod_info');
  if (any(t, WANTS) && !I.has('rto') && !d.negated) I.add('wants');
  const no = any(notNo, NO) && !negReturn;
  if (no) I.add('no');
  if (!no && (any(raw, YES) || YES_EMOJI.test(text))) I.add('yes');
  if (any(raw, THANKS)) I.add('thanks');
  if (any(raw, GREET)) I.add('greeting');
  if (I.has('promise') && /\s(?:if|then|or|else|toh?|phir|warna|nahi toh?|ya|pehle|अगर|तो|वरना|या|பிறகு|இல்லை என்றால்|\S*த்தால்|\S*டால்)\s/u.test(raw)) u.conditional = true;

  // When is a paid second opinion worthwhile? Nothing matched, several goals compete, or a long message matched only weakly.
  const goals = (['rto', 'prepaid', 'schedule', 'promise', 'human', 'already_received', 'off_topic', 'address'] as Intent[]).filter((g) => I.has(g));
  const words = bare.split(' ').length;
  if (!I.size) { I.add('unknown'); u.sure = false; }
  else if (goals.includes('rto') && (goals.includes('schedule') || goals.includes('prepaid'))) u.sure = false;
  else if (!goals.length && words > 6 && !I.has('abuse')) u.sure = false;
  else if (goals.length && words > 22) u.sure = false;
  return u;
}
