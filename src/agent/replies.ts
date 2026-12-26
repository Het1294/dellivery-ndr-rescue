// Everything the customer can read. Fixed, reviewed wording: the LLM never writes to a customer,
// so it cannot promise a refund, invent a date or repeat an injected instruction.
import { addDays, istDate, slotOpen, SLOTS, validDays, weekday, type Slot } from '../time.ts';
import type { Lang } from './nlu.ts';

type T = Record<Lang, string>;
const SLOT_NAME: Record<Slot, T> = {
  morning: { en: 'morning', hinglish: 'subah', hi: 'सुबह', ta: 'காலை' },
  afternoon: { en: 'afternoon', hinglish: 'dopahar', hi: 'दोपहर', ta: 'மதியம்' },
  evening: { en: 'evening', hinglish: 'shaam', hi: 'शाम', ta: 'மாலை' },
};
const WD: Record<Lang, string[]> = {
  en: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
  hinglish: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
  hi: ['रविवार', 'सोमवार', 'मंगलवार', 'बुधवार', 'गुरुवार', 'शुक्रवार', 'शनिवार'],
  ta: ['ஞாயிறு', 'திங்கள்', 'செவ்வாய்', 'புதன்', 'வியாழன்', 'வெள்ளி', 'சனி'],
};
const MON: Record<Lang, string[]> = {
  en: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
  hinglish: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
  hi: ['जनवरी', 'फरवरी', 'मार्च', 'अप्रैल', 'मई', 'जून', 'जुलाई', 'अगस्त', 'सितंबर', 'अक्टूबर', 'नवंबर', 'दिसंबर'],
  ta: ['ஜனவரி', 'பிப்ரவரி', 'மார்ச்', 'ஏப்ரல்', 'மே', 'ஜூன்', 'ஜூலை', 'ஆகஸ்ட்', 'செப்டம்பர்', 'அக்டோபர்', 'நவம்பர்', 'டிசம்பர்'],
};
export function fmtDay(date: string, l: Lang): string {
  const diff = Math.round((Date.parse(date) - Date.parse(istDate())) / 86400_000);
  const rel: Record<number, T> = { 0: { en: 'today', hinglish: 'aaj', hi: 'आज', ta: 'இன்று' }, 1: { en: 'tomorrow', hinglish: 'kal', hi: 'कल', ta: 'நாளை' } };
  const base = `${WD[l][weekday(date)]} ${Number(date.slice(8))} ${MON[l][Number(date.slice(5, 7)) - 1]}`;
  return rel[diff] ? `${rel[diff]![l]} (${base})` : base;
}
export const fmtSlot = (s: Slot, l: Lang) => SLOT_NAME[s][l];
export const daysList = (l: Lang) => validDays().map((d) => fmtDay(d, l)).join(', ');
const slotsList = (l: Lang, date?: string) => SLOTS.filter((s) => !date || slotOpen(date, s)).map((s) => fmtSlot(s, l)).join(' / ');

const M = {
  open_unreachable: {
    en: 'Our courier tried to deliver your order but could not reach you. Do you still want it? Tell me a day and time: {days}; {slots}.',
    hinglish: 'Hamare courier ne delivery try ki thi, par aapse baat nahi ho payi. Kya aapko order chahiye? Din aur samay bata dijiye: {days}; {slots}.',
    hi: 'हमारे कूरियर ने डिलीवरी की कोशिश की थी, पर आपसे संपर्क नहीं हो पाया। क्या आपको ऑर्डर चाहिए? दिन और समय बताइए: {days}; {slots}।',
    ta: 'எங்கள் கூரியர் டெலிவரி செய்ய முயன்றார், ஆனால் உங்களைத் தொடர்புகொள்ள முடியவில்லை. ஆர்டர் வேண்டுமா? நாளும் நேரமும் சொல்லுங்கள்: {days}; {slots}.' },
  open_future: {
    en: 'You asked our courier to come later. Which day and time suits you? {days}; {slots}.',
    hinglish: 'Aapne courier ko baad mein aane ko kaha tha. Kaunsa din aur samay theek rahega? {days}; {slots}.',
    hi: 'आपने कूरियर को बाद में आने को कहा था। कौन सा दिन और समय ठीक रहेगा? {days}; {slots}।',
    ta: 'கூரியரைப் பிறகு வரச் சொன்னீர்கள். எந்த நாள், எந்த நேரம் வசதி? {days}; {slots}.' },
  open_refused: {
    en: 'The courier marked your order as refused. Do you want us to deliver it again, or should it go back to the seller?',
    hinglish: 'Courier ne bataya ki order lene se mana hua. Dobara deliver karein, ya seller ko wapas bhej dein?',
    hi: 'कूरियर ने बताया कि ऑर्डर लेने से मना किया गया। दोबारा डिलीवर करें, या विक्रेता को वापस भेज दें?',
    ta: 'ஆர்டர் ஏற்கப்படவில்லை என்று கூரியர் தெரிவித்தார். மீண்டும் டெலிவரி செய்யவா, அல்லது விற்பனையாளருக்குத் திருப்பி அனுப்பவா?' },
  open_not_ordered: {
    en: 'The courier noted that this order was not placed by you. Someone at home may have ordered it. Do you want it delivered, or should it go back to the seller?',
    hinglish: 'Courier ke mutabik aapne kaha ki order aapne nahi kiya. Ho sakta hai ghar mein kisi ne kiya ho. Deliver karein, ya seller ko wapas bhej dein?',
    hi: 'कूरियर के अनुसार आपने कहा कि यह ऑर्डर आपने नहीं किया। हो सकता है घर में किसी ने किया हो। डिलीवर करें, या विक्रेता को वापस भेज दें?',
    ta: 'இந்த ஆர்டரை நீங்கள் செய்யவில்லை என்று கூரியர் குறிப்பிட்டார். வீட்டில் வேறு யாராவது செய்திருக்கலாம். டெலிவரி செய்யவா, அல்லது விற்பனையாளருக்குத் திருப்பி அனுப்பவா?' },
  open_cod: {
    en: 'Cash was not ready when our courier came (₹{amount}). You can pay online instead (we switch the order to prepaid), or tell me a day and time to come again: {days}; {slots}.',
    hinglish: 'Courier aaya tab cash ready nahi tha (₹{amount}). Aap online pay kar sakte hain (order prepaid ho jayega), ya dobara aane ka din aur samay bata dijiye: {days}; {slots}.',
    hi: 'कूरियर के आने पर नकद तैयार नहीं था (₹{amount})। आप ऑनलाइन भुगतान कर सकते हैं (ऑर्डर प्रीपेड हो जाएगा), या दोबारा आने का दिन और समय बताइए: {days}; {slots}।',
    ta: 'கூரியர் வந்தபோது பணம் தயாராக இல்லை (₹{amount}). ஆன்லைனில் செலுத்தலாம் (ஆர்டர் ப்ரீபெய்டாக மாறும்), அல்லது மீண்டும் வர நாளும் நேரமும் சொல்லுங்கள்: {days}; {slots}.' },
  open_addr_pin: {
    en: 'The pincode on your order does not match the address. Please send your full address with house number, landmark and the correct 6-digit pincode.',
    hinglish: 'Order ka pincode address se match nahi ho raha. Please ghar ka number, landmark aur sahi 6-digit pincode ke saath poora address bhejiye.',
    hi: 'ऑर्डर का पिनकोड पते से मेल नहीं खा रहा। कृपया मकान नंबर, लैंडमार्क और सही 6 अंकों के पिनकोड के साथ पूरा पता भेजिए।',
    ta: 'ஆர்டரில் உள்ள பின்கோடு முகவரியுடன் பொருந்தவில்லை. வீட்டு எண், அடையாளம், சரியான 6 இலக்க பின்கோடுடன் முழு முகவரியை அனுப்புங்கள்.' },
  open_addr_house: {
    en: 'Our courier could not find you because the house number is missing. Please send your house number, landmark and 6-digit pincode.',
    hinglish: 'Address mein ghar ka number nahi tha, isliye courier pahunch nahi paya. Please ghar ka number, landmark aur 6-digit pincode bhejiye.',
    hi: 'पते में मकान नंबर नहीं था, इसलिए कूरियर पहुंच नहीं पाया। कृपया मकान नंबर, लैंडमार्क और 6 अंकों का पिनकोड भेजिए।',
    ta: 'முகவரியில் வீட்டு எண் இல்லாததால் கூரியரால் வர முடியவில்லை. வீட்டு எண், அடையாளம், 6 இலக்க பின்கோடு அனுப்புங்கள்.' },
  open_addr_landmark: {
    en: 'Our courier could not locate your address. Please send a landmark nearby, and check the house number and 6-digit pincode.',
    hinglish: 'Courier ko aapka address nahi mila. Please paas ka landmark bhejiye, aur ghar ka number aur 6-digit pincode bhi check karke bata dijiye.',
    hi: 'कूरियर को आपका पता नहीं मिला। कृपया पास का लैंडमार्क भेजिए, और मकान नंबर व 6 अंकों का पिनकोड भी जांचकर बताइए।',
    ta: 'கூரியரால் உங்கள் முகவரியைக் கண்டுபிடிக்க முடியவில்லை. அருகிலுள்ள அடையாளத்தை அனுப்புங்கள்; வீட்டு எண்ணும் 6 இலக்க பின்கோடும் சரிபார்த்துச் சொல்லுங்கள்.' },
  ask_day: {
    en: 'Which day should we come? {days}.', hinglish: 'Kis din aayein? {days}.', hi: 'किस दिन आएं? {days}।', ta: 'எந்த நாள் வர வேண்டும்? {days}.' },
  ask_day_slot: {
    en: 'Sure. Which day and time should we come? {days}; {slots}.', hinglish: 'Zaroor. Kis din aur kis samay aayein? {days}; {slots}.',
    hi: 'ज़रूर। किस दिन और किस समय आएं? {days}; {slots}।', ta: 'சரி. எந்த நாள், எந்த நேரம் வர வேண்டும்? {days}; {slots}.' },
  ask_slot: {
    en: '{day}: which time suits you, {slots}?', hinglish: '{day}: kaunsa samay theek rahega, {slots}?', hi: '{day}: कौन सा समय ठीक रहेगा, {slots}?', ta: '{day}: எந்த நேரம் வசதி, {slots}?' },
  sunday: {
    en: 'We do not deliver on Sundays.', hinglish: 'Sunday ko delivery nahi hoti.', hi: 'रविवार को डिलीवरी नहीं होती।', ta: 'ஞாயிற்றுக்கிழமை டெலிவரி இல்லை.' },
  too_far: {
    en: 'We can only book up to 3 days ahead.', hinglish: 'Hum sirf agle 3 din tak ki booking kar sakte hain.', hi: 'हम केवल अगले 3 दिन तक की बुकिंग कर सकते हैं।', ta: 'அடுத்த 3 நாட்களுக்குள் மட்டுமே பதிவு செய்ய முடியும்.' },
  past: {
    en: 'That time has already passed.', hinglish: 'Woh samay nikal chuka hai.', hi: 'वह समय निकल चुका है।', ta: 'அந்த நேரம் கடந்துவிட்டது.' },
  c_slot: {
    en: 'Delivery on {day}, {slot}', hinglish: 'Delivery: {day}, {slot}', hi: 'डिलीवरी: {day}, {slot}', ta: 'டெலிவரி: {day}, {slot}' },
  c_address: {
    en: 'New address: {address}', hinglish: 'Naya address: {address}', hi: 'नया पता: {address}', ta: 'புதிய முகவரி: {address}' },
  c_prepaid: {
    en: 'Switch to online payment (₹{amount}). You will get the payment link separately', hinglish: 'Online payment (₹{amount}). Payment link aapko alag se milega',
    hi: 'ऑनलाइन भुगतान (₹{amount})। पेमेंट लिंक आपको अलग से मिलेगा', ta: 'ஆன்லைன் கட்டணம் (₹{amount}). கட்டண லிங்க் தனியாக வரும்' },
  c_rto: {
    en: 'Cancel delivery and send the order back to the seller', hinglish: 'Delivery cancel karke order seller ko wapas bhejna', hi: 'डिलीवरी रद्द करके ऑर्डर विक्रेता को वापस भेजना', ta: 'டெலிவரியை ரத்து செய்து ஆர்டரை விற்பனையாளருக்குத் திருப்பி அனுப்புதல்' },
  confirm: {
    en: 'Please confirm:\n{items}\nIs this correct? Reply YES or tell me what to change.', hinglish: 'Please confirm kijiye:\n{items}\nKya yeh sahi hai? YES likhiye ya badlav bata dijiye.',
    hi: 'कृपया पुष्टि कीजिए:\n{items}\nक्या यह सही है? "हाँ" लिखिए या बदलाव बताइए।', ta: 'உறுதி செய்யுங்கள்:\n{items}\nஇது சரியா? "ஆம்" என்று பதிலளியுங்கள் அல்லது மாற்றத்தைச் சொல்லுங்கள்.' },
  d_reattempt: {
    en: 'Done. Your delivery is booked for {day}, {slot}.', hinglish: 'Ho gaya. Aapki delivery {day}, {slot} ke liye book hai.', hi: 'हो गया। आपकी डिलीवरी {day}, {slot} के लिए बुक है।', ta: 'முடிந்தது. உங்கள் டெலிவரி {day}, {slot} நேரத்திற்குப் பதிவாகியுள்ளது.' },
  d_address: {
    en: 'Your address is updated.', hinglish: 'Aapka address update ho gaya hai.', hi: 'आपका पता अपडेट हो गया है।', ta: 'உங்கள் முகவரி புதுப்பிக்கப்பட்டது.' },
  d_prepaid: {
    en: 'Your order is now prepaid. The payment link will reach you separately. Never share an OTP or PIN in this chat.', hinglish: 'Aapka order ab prepaid hai. Payment link alag se aayega. Is chat mein OTP ya PIN kabhi share na karein.',
    hi: 'आपका ऑर्डर अब प्रीपेड है। पेमेंट लिंक अलग से आएगा। इस चैट में OTP या PIN कभी साझा न करें।', ta: 'உங்கள் ஆர்டர் இப்போது ப்ரீபெய்ட். கட்டண லிங்க் தனியாக வரும். இந்த சாட்டில் OTP அல்லது PIN பகிர வேண்டாம்.' },
  d_rto: {
    en: 'Okay, the delivery is cancelled and the order is going back to the seller.', hinglish: 'Theek hai, delivery cancel ho gayi hai aur order seller ko wapas ja raha hai.',
    hi: 'ठीक है, डिलीवरी रद्द कर दी गई है और ऑर्डर विक्रेता को वापस जा रहा है।', ta: 'சரி, டெலிவரி ரத்து செய்யப்பட்டது; ஆர்டர் விற்பனையாளருக்குத் திரும்புகிறது.' },
  optional_slot: {
    en: 'If you want a specific day and time, tell me: {days}; {slots}.', hinglish: 'Agar koi khaas din aur samay chahiye to bata dijiye: {days}; {slots}.', hi: 'अगर कोई खास दिन और समय चाहिए तो बताइए: {days}; {slots}।', ta: 'குறிப்பிட்ட நாளும் நேரமும் வேண்டுமென்றால் சொல்லுங்கள்: {days}; {slots}.' },
  saving: {
    en: 'I have your request. Our delivery system is slow right now, so I am still saving it. I will message you here once it is confirmed.', hinglish: 'Aapki request mil gayi hai. System abhi slow hai, isliye save ho rahi hai. Confirm hote hi yahin message karunga.',
    hi: 'आपका अनुरोध मिल गया है। सिस्टम अभी धीमा है, इसलिए सेव हो रहा है। पक्का होते ही यहीं संदेश भेजूंगा।', ta: 'உங்கள் கோரிக்கை கிடைத்தது. சிஸ்டம் மெதுவாக உள்ளது, சேமித்துக்கொண்டிருக்கிறேன். உறுதியானதும் இங்கேயே தெரிவிப்பேன்.' },
  ask_line1: {
    en: 'Please send your house or flat number and street.', hinglish: 'Please apna ghar ya flat number aur gali/road bhejiye.', hi: 'कृपया अपना मकान या फ्लैट नंबर और गली/रोड भेजिए।', ta: 'வீட்டு அல்லது பிளாட் எண்ணும் தெருவும் அனுப்புங்கள்.' },
  ask_landmark: {
    en: 'Thanks. Which landmark is nearby? (For example a shop, temple or school. Say "no landmark" if there is none.)', hinglish: 'Shukriya. Paas mein kaunsa landmark hai? (Jaise dukaan, mandir ya school. Na ho to "landmark nahi" likhiye.)',
    hi: 'शुक्रिया। पास में कौन सा लैंडमार्क है? (जैसे दुकान, मंदिर या स्कूल। न हो तो "लैंडमार्क नहीं" लिखिए।)', ta: 'நன்றி. அருகில் என்ன அடையாளம் உள்ளது? (கடை, கோவில், பள்ளி போன்றவை. இல்லையென்றால் "அடையாளம் இல்லை" என்று எழுதுங்கள்.)' },
  ask_pincode: {
    en: 'What is the correct 6-digit pincode?', hinglish: 'Sahi 6-digit pincode kya hai?', hi: 'सही 6 अंकों का पिनकोड क्या है?', ta: 'சரியான 6 இலக்க பின்கோடு என்ன?' },
  bad_pincode: {
    en: '{pin} is not a valid pincode. A pincode has 6 digits. Please check and send it again.', hinglish: '{pin} sahi pincode nahi hai. Pincode 6 digit ka hota hai. Please check karke dobara bhejiye.', hi: '{pin} सही पिनकोड नहीं है। पिनकोड 6 अंकों का होता है। कृपया जांचकर दोबारा भेजिए।', ta: '{pin} சரியான பின்கோடு அல்ல. பின்கோடு 6 இலக்கம். சரிபார்த்து மீண்டும் அனுப்புங்கள்.' },
  unserviceable: {
    en: 'Sorry, we do not deliver to pincode {pin}. Please check it, or send another address where we can deliver.', hinglish: 'Sorry, pincode {pin} par hamari delivery nahi hai. Please check kijiye, ya koi doosra address bhejiye.',
    hi: 'माफ़ कीजिए, पिनकोड {pin} पर हमारी डिलीवरी नहीं है। कृपया जांच लीजिए, या कोई दूसरा पता भेजिए।', ta: 'மன்னிக்கவும், {pin} பின்கோடுக்கு எங்கள் டெலிவரி இல்லை. சரிபாருங்கள், அல்லது வேறு முகவரி அனுப்புங்கள்.' },
  no_promise: {
    en: 'I am not able to offer discounts, refunds or changes to the price.', hinglish: 'Main discount, refund ya price mein koi badlav nahi de sakta.', hi: 'मैं छूट, रिफंड या कीमत में कोई बदलाव नहीं दे सकता।', ta: 'தள்ளுபடி, ரீஃபண்ட் அல்லது விலை மாற்றம் எதையும் என்னால் வழங்க முடியாது.' },
  choice: {
    en: 'I can deliver it again on a day you choose ({days}), or send it back to the seller. Which do you prefer?', hinglish: 'Main aapke chune hue din dobara delivery karwa sakta hoon ({days}), ya seller ko wapas bhej sakta hoon. Aap kya chahenge?',
    hi: 'मैं आपके चुने हुए दिन दोबारा डिलीवरी करवा सकता हूँ ({days}), या विक्रेता को वापस भेज सकता हूँ। आप क्या चाहेंगे?', ta: 'நீங்கள் சொல்லும் நாளில் மீண்டும் டெலிவரி செய்யலாம் ({days}), அல்லது விற்பனையாளருக்குத் திருப்பி அனுப்பலாம். எது வேண்டும்?' },
  no_cash: {
    en: 'No problem. You can pay online instead, or tell me a day and time when cash will be ready: {days}; {slots}.', hinglish: 'Koi baat nahi. Aap online pay kar sakte hain, ya cash kab ready hoga woh din aur samay bata dijiye: {days}; {slots}.',
    hi: 'कोई बात नहीं। आप ऑनलाइन भुगतान कर सकते हैं, या बताइए नकद किस दिन और समय तैयार रहेगा: {days}; {slots}।', ta: 'பரவாயில்லை. ஆன்லைனில் செலுத்தலாம், அல்லது பணம் தயாராக இருக்கும் நாளும் நேரமும் சொல்லுங்கள்: {days}; {slots}.' },
  off_topic: {
    en: 'I can only help with this delivery.', hinglish: 'Main sirf is delivery mein madad kar sakta hoon.', hi: 'मैं सिर्फ़ इस डिलीवरी में मदद कर सकता हूँ।', ta: 'இந்த டெலிவரி தொடர்பாக மட்டுமே என்னால் உதவ முடியும்.' },
  clarify: {
    en: 'Sorry, I did not understand that. You can give a day and time for delivery, a corrected address, ask to pay online, or ask us to return the order.', hinglish: 'Sorry, main samajh nahi paya. Aap delivery ka din aur samay, sahi address, online payment, ya order wapas bhejne ke liye bata sakte hain.',
    hi: 'माफ़ कीजिए, मैं समझ नहीं पाया। आप डिलीवरी का दिन और समय, सही पता, ऑनलाइन भुगतान, या ऑर्डर वापस भेजने के लिए बता सकते हैं।', ta: 'மன்னிக்கவும், புரியவில்லை. டெலிவரி நாள் மற்றும் நேரம், சரியான முகவரி, ஆன்லைன் கட்டணம், அல்லது ஆர்டரைத் திருப்பி அனுப்புவது பற்றிச் சொல்லலாம்.' },
  what_change: {
    en: 'No problem, nothing is saved yet. What should I change?', hinglish: 'Koi baat nahi, abhi kuch save nahi hua hai. Kya badalna hai?', hi: 'कोई बात नहीं, अभी कुछ सेव नहीं हुआ है। क्या बदलना है?', ta: 'பரவாயில்லை, இன்னும் எதுவும் சேமிக்கப்படவில்லை. எதை மாற்ற வேண்டும்?' },
  close: {
    en: 'I am sorry for the trouble. I will not take more of your time. If you need help with this order, our support team is available: reply here any time and a person will assist you.', hinglish: 'Aapko hui pareshani ke liye maafi chahta hoon. Main aur samay nahi lunga. Madad chahiye ho to hamari support team hai: yahan reply kijiye, team aapse baat karegi.',
    hi: 'आपको हुई परेशानी के लिए माफ़ी चाहता हूँ। मैं और समय नहीं लूंगा। मदद चाहिए हो तो हमारी सपोर्ट टीम है: यहां जवाब दीजिए, टीम आपसे बात करेगी।', ta: 'சிரமத்திற்கு மன்னிக்கவும். இனி உங்கள் நேரத்தை எடுக்க மாட்டேன். உதவி தேவைப்பட்டால் எங்கள் சப்போர்ட் டீம் உள்ளது: இங்கே பதிலளியுங்கள், ஒருவர் உதவுவார்.' },
  opted_out: {
    en: 'Done. You will not get any more messages from us about this order.', hinglish: 'Ho gaya. Is order ke baare mein aapko ab koi message nahi aayega.', hi: 'हो गया। इस ऑर्डर के बारे में अब आपको कोई संदेश नहीं आएगा।', ta: 'சரி. இந்த ஆர்டர் பற்றி இனி எங்களிடமிருந்து எந்தச் செய்தியும் வராது.' },
  handoff: {
    en: 'I am passing this to our support team. A person will reply to you here.', hinglish: 'Main yeh hamari support team ko de raha hoon. Team aapko yahin reply karegi.', hi: 'मैं यह हमारी सपोर्ट टीम को दे रहा हूँ। टीम आपको यहीं जवाब देगी।', ta: 'இதை எங்கள் சப்போர்ட் டீமிடம் ஒப்படைக்கிறேன். அவர்கள் இங்கேயே பதிலளிப்பார்கள்.' },
  change_after: {
    en: 'Your request is already saved ({done}). To avoid a double booking I cannot change it myself, so our support team will handle this and reply here.', hinglish: 'Aapki request save ho chuki hai ({done}). Double booking na ho, isliye main khud badal nahi sakta. Hamari support team ise dekhegi aur yahin reply karegi.',
    hi: 'आपका अनुरोध सेव हो चुका है ({done})। दोहरी बुकिंग न हो, इसलिए मैं खुद नहीं बदल सकता। हमारी सपोर्ट टीम इसे देखेगी और यहीं जवाब देगी।', ta: 'உங்கள் கோரிக்கை ஏற்கனவே சேமிக்கப்பட்டது ({done}). இரட்டைப் பதிவைத் தவிர்க்க நானே மாற்ற முடியாது; எங்கள் சப்போர்ட் டீம் பார்த்து இங்கேயே பதிலளிக்கும்.' },
  already: {
    en: 'This is already saved: {done}. Nothing more is needed.', hinglish: 'Yeh pehle se save hai: {done}. Aur kuch karne ki zaroorat nahi.', hi: 'यह पहले से सेव है: {done}। और कुछ करने की ज़रूरत नहीं।', ta: 'இது ஏற்கனவே சேமிக்கப்பட்டது: {done}. வேறெதுவும் தேவையில்லை.' },
  thanks: { en: 'You are welcome.', hinglish: 'Aapka swagat hai.', hi: 'आपका स्वागत है।', ta: 'நன்றி.' },
  who: {
    en: 'I am the automated delivery assistant of Dellivery, the courier for your {brand} order ({item}, ₹{amount} cash on delivery). I never ask for an OTP, PIN or card details.', hinglish: 'Main Dellivery ka automated delivery assistant hoon. Aapka {brand} order hai ({item}, ₹{amount} cash on delivery). Main kabhi OTP, PIN ya card details nahi maangta.',
    hi: 'मैं Dellivery का ऑटोमेटेड डिलीवरी असिस्टेंट हूँ। आपका {brand} ऑर्डर है ({item}, ₹{amount} कैश ऑन डिलीवरी)। मैं कभी OTP, PIN या कार्ड की जानकारी नहीं मांगता।', ta: 'நான் Dellivery-இன் தானியங்கி டெலிவரி உதவியாளர். உங்கள் {brand} ஆர்டர் ({item}, ₹{amount} கேஷ் ஆன் டெலிவரி). OTP, PIN, கார்டு விவரங்களை நான் ஒருபோதும் கேட்க மாட்டேன்.' },
  reminder: {
    en: 'A quick reminder about your {brand} order. This is the only reminder we will send.', hinglish: 'Aapke {brand} order ke baare mein ek reminder. Hum yeh ek hi reminder bhejenge.', hi: 'आपके {brand} ऑर्डर के बारे में एक रिमाइंडर। हम यह एक ही रिमाइंडर भेजेंगे।', ta: 'உங்கள் {brand} ஆர்டர் பற்றிய நினைவூட்டல். இந்த ஒரு நினைவூட்டல் மட்டுமே அனுப்புவோம்.' },
  greet_friendly: { en: 'Hi {name}! 👋 Dellivery here about your {brand} order ({item}).', hinglish: 'Hi {name}! 👋 Dellivery se, aapke {brand} order ({item}) ke baare mein.', hi: 'नमस्ते {name}! 👋 Dellivery से, आपके {brand} ऑर्डर ({item}) के बारे में।', ta: 'வணக்கம் {name}! 👋 உங்கள் {brand} ஆர்டர் ({item}) பற்றி Dellivery-இலிருந்து.' },
  greet_formal: { en: 'Hello {name}, this is Dellivery regarding your {brand} order ({item}).', hinglish: 'Namaste {name}, Dellivery se, aapke {brand} order ({item}) ke sambandh mein.', hi: 'नमस्ते {name} जी, यह संदेश Dellivery से आपके {brand} ऑर्डर ({item}) के संबंध में है।', ta: 'வணக்கம் {name}, உங்கள் {brand} ஆர்டர் ({item}) தொடர்பாக Dellivery-இலிருந்து.' },
  footer: { en: 'Reply STOP to stop messages.', hinglish: 'Message band karne ke liye STOP likhiye.', hi: 'संदेश बंद करने के लिए STOP लिखिए।', ta: 'செய்திகளை நிறுத்த STOP என்று அனுப்புங்கள்.' },
} satisfies Record<string, T>;
export type MsgKey = keyof typeof M;
export const ALL_TEMPLATES = M;

export function say(key: MsgKey, l: Lang, v: Record<string, string | number> = {}): string {
  const vars: Record<string, string | number> = { days: daysList(l), slots: slotsList(l), ...v };
  return M[key][l].replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ''));
}
export const slotChoices = slotsList;
/** Shown under an English opening when we do not know the customer's language. */
export const LANG_HINT = 'हिंदी / தமிழ் / Hinglish mein bhi reply kar sakte hain.';
export const tomorrow = () => addDays(istDate(), 1);
