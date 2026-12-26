// Local-only address parsing. Addresses never go to an LLM, so this file has to cope with four languages on its own.
export interface AddressParts { line1?: string; landmark?: string; pincode?: string; badPincode?: string; noLandmark?: boolean }

/** Devanagari and Tamil digits to ASCII. */
export const normDigits = (s: string) => s.replace(/[\u0966-\u096F]/g, (c) => String(c.charCodeAt(0) - 0x966)).replace(/[\u0BE6-\u0BEF]/g, (c) => String(c.charCodeAt(0) - 0xbe6));

const PIN_LABEL = '(?:pin\\s*-?\\s*code|pin\\s*no\\.?|postal\\s*code|zip(?:\\s*code)?|\\bpin\\b|पिन\\s*कोड|पिनकोड|पिन|பின்\\s*கோடு|பின்கோடு|பின்\\s*எண்|அஞ்சல்\\s*குறியீடு)';
const LABELLED_PIN = new RegExp(`${PIN_LABEL}\\s*(?:is|hai|no\\.?|number|galat|sahi|should\\s*be|है|:|-|=|\\s)*(\\d(?:[ -]?\\d){0,8})(?!\\d)`, 'giu');
const CUES = /\b(?:flat|house|h\.?\s?no|plot|door|villa|sector|street|road|rd|marg|nagar|colony|lane|cross|main|apartments?|apts?|floor|block|tower|society|extension|enclave|layout|phase|makaan|makan|ghar\s*(?:no|number)|gali|mohalla|chowk|vihar|puram|salai|theru|veedu)\b|मकान|फ्लैट|फ़्लैट|प्लॉट|गली|रोड|नगर|सेक्टर|कॉलोनी|मोहल्ला|अपार्टमेंट|வீடு|தெரு|நகர்|பிளாட்|சாலை|கதவு|அபார்ட்மெண்ட்/iu;
const NEAR_PRE = /(?:\blandmark|लैंडमार्क|लैंड\s*मार्क|லேண்ட்மார்க்|அடையாளம்|\bnear(?:\s*by|\s*to)?|\bopposite(?:\s*to)?|\bopp\.?|\bbehind|\bbeside|\bnext\s*to|\bin\s*front\s*of|\badjacent\s*to)\s*(?:is|hai|है|to|the|:|-|=)*\s+((?:[^,;\n।.]|(?<=\b(?:st|dr|mr|no|opp))\.)+)/iu;
const NEAR_POST = /([^,;\n।.]+?)\s*(?:\b(?:ke|kay)\s*(?:paas|pass|pas|samne|saamne|peeche|piche|bagal)\b(?:\s*(?:mein|me|hai|main))*|के\s*(?:पास|सामने|पीछे|बगल)(?:\s*(?:में|है))*|(?:க்கு\s*)?(?:அருகில்|அருகே|பக்கத்தில்|எதிரில்|எதிரே|பின்னால்)|\b(?:pakkathula|pakkathil|arugil|ethire)\b)/iu;
const NO_LANDMARK = /\bno\s+landmark|landmark\s*(?:nahi|nahin|nhi|illa|none|no)\b|koi\s+landmark\s+nah|लैंडमार्क\s*नहीं|कोई\s*लैंडमार्क\s*नहीं|(?:லேண்ட்மார்க்|அடையாளம்)\s*இல்லை/iu;
const CITY = /^(?:mumbai|bombay|pune|delhi|new delhi|lucknow|hyderabad|bengaluru|bangalore|chennai|madras|coimbatore|patna|jaipur|maharashtra|karnataka|tamil ?nadu|telangana|bihar|rajasthan|u\.?p\.?|uttar pradesh|india|मुंबई|पुणे|दिल्ली|लखनऊ|पटना|जयपुर|சென்னை|கோயம்புத்தூர்)$/iu;
const LEAD_IN = [
  /^(?:sorry|yes|yeah|ok(?:ay)?|haan?|ji|please|hi|hello|bhaiya|bhai|sir|actually|no|nahi|aama|हाँ|हां|जी|माफ़? कीजिए|नहीं|ஆம்|மன்னிக்கவும்|இல்லை)[\s:,-]+/iu,
  /^(?:it\s+is|it's|its|this\s+is|i\s+(?:live|stay)\s+(?:at|in)|(?:please\s+)?(?:deliver|send|come|update|change)(?:\s+(?:it|this|my\s+address))?\s+(?:to|at)|write|likho|likhiye)\s+/iu,
  /^(?:(?:my|the|full|complete|correct|new|right|actual|mera|naya|nayi|sahi|pura|poora|mere\s+ghar\s+ka|मेरा|सही|नया|पूरा|சரியான|புதிய|என்|முழு|en)\s+)*(?:address|pata|पता|एड्रेस|முகவரி)\s*(?:is\s+now|is|hai|yeh?\s+hai|ye\s+hai|यह\s+है|है|:|-|=)*\s*/iu,
];
const NOTE = /\b(?:wrong|incorrect|galat|missing|incomplete|adhura|courier|deliver\w*|delivery|bhej\w*|sorry|please|update|correct|sahi|not|nahi|thanks|thank|theek|thik|chahiye|aa\s*ja[oi]|come|call|phone)\b|गलत|ग़लत|सही|अधूरा|नहीं|भेज|आ जाइए|धन्यवाद|தவறு|சரியான|அனுப்ப|வாருங்கள்|இல்லை|நன்றி/iu;
const TIME_ONLY = /^(?:\s|\b(?:kal|parso|parson|aaj|tomorrow|today|day|after|in|the|on|ko|mein|me|subah|dopahar|shaam|sham|morning|afternoon|evening|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b|कल|परसों|आज|सुबह|दोपहर|शाम|को|में|நாளை|மறுநாள்|இன்று|காலை|மதியம்|மாலை)+$/iu;

export function looksLikeAddress(text: string): boolean {
  const s = normDigits(text);
  if (/(?<!\d)\d{6}(?!\d)/.test(s) || new RegExp(PIN_LABEL + '[^\\d]{0,12}\\d', 'iu').test(s)) return true;
  if (CUES.test(s) && /\d/.test(s)) return true;
  if (/(?:landmark|address|pata|पता|முகவரி)/iu.test(s) && /[,:]|\d/.test(s)) return true;
  return s.split(',').length >= 3 && /\d/.test(s);
}

function takePincode(s: string, expecting: boolean): { rest: string; pin?: string; bad?: string } {
  const neg = (end: number, start: number) => /^\s*(?:nahi|nahin|not(?!\s*\d)|galat|wrong|नहीं|गलत|இல்லை|தவறு)/iu.test(s.slice(end)) || /(?:\bnot|\binstead\s+of|ki\s+jagah)\s*$/iu.test(s.slice(0, start));
  const found: { v: string; a: number; b: number; labelled: boolean }[] = [];
  for (const m of s.matchAll(LABELLED_PIN)) found.push({ v: m[1]!.replace(/\D/g, ''), a: m.index!, b: m.index! + m[0].length, labelled: true });
  for (const m of s.matchAll(/(?<!\d)(?:\d{6}|\d{3} \d{3})(?!\d)/g)) if (!found.some((f) => m.index! >= f.a && m.index! < f.b)) found.push({ v: m[0].replace(/\D/g, ''), a: m.index!, b: m.index! + m[0].length, labelled: false });
  if (!found.length) for (const m of s.matchAll(/(?<!\d)(\d{5}|\d{7,8})(?!\d)/g)) found.push({ v: m[1]!, a: m.index!, b: m.index! + m[0].length, labelled: false });
  if (!found.length && expecting) for (const m of s.matchAll(/(?<!\d)\d{3,4}(?!\d)/g)) found.push({ v: m[0], a: m.index!, b: m.index! + m[0].length, labelled: false });
  if (!found.length) return { rest: s };
  let rest = s;
  for (const f of [...found].sort((x, y) => y.a - x.a)) rest = rest.slice(0, f.a) + ' , ' + rest.slice(f.b);
  const kept = found.filter((f) => !neg(f.b, f.a));
  const pool = kept.length ? kept : [];
  const good = pool.filter((f) => /^[1-9]\d{5}$/.test(f.v)).pop();
  if (good) return { rest, pin: good.v };
  const bad = pool.pop();
  return bad ? { rest, bad: bad.v } : { rest };
}
const tidy = (s: string) => s.replace(/\s+/g, ' ').replace(/^[\s,.:;-]+|[\s,.:;-]+$/g, '').trim();
const cleanMark = (s: string) => tidy(tidy(s).replace(/^(?:landmark|is|the|hai|लैंडमार्क|लैंड मार्क|லேண்ட்மார்க்|அடையாளம்)\s+/iu, '').replace(/\s+(?:hai|है|only|and|aur|please|landmark\s+hai)$/iu, ''));

/** `need` is what the agent just asked for; it lets a bare answer such as "SBI ATM" count as a landmark. */
export function extractAddress(text: string, need?: string): AddressParts {
  const out: AddressParts = {};
  let s = normDigits(text).replace(/\b(h|no|opp|st|dr|apt|bldg|rd)\.\s+/gi, '$1 ').replace(/\s+(?:but|lekin)\s+/gi, ' , ');
  const pin = takePincode(s, need === 'pincode');
  s = pin.rest;
  if (pin.pin) out.pincode = pin.pin;
  if (pin.bad) out.badPincode = pin.bad;
  if (NO_LANDMARK.test(s) || (need === 'landmark' && /^\s*(?:no|none|nahi(?: hai)?|nahin|koi nahi|nothing|नहीं|कोई नहीं|இல்லை|illa)[\s.!]*$/iu.test(s))) { out.noLandmark = true; s = s.replace(NO_LANDMARK, ' , '); }

  const pre = NEAR_PRE.exec(s);
  if (pre) {
    let mark = pre[1]!;
    const inner = NEAR_POST.exec(mark);
    if (inner) mark = inner[1]!;
    out.landmark = cleanMark(mark);
    s = s.slice(0, pre.index) + ' , ' + s.slice(pre.index + pre[0].length);
  } else {
    const post = NEAR_POST.exec(s);
    if (post) {
      const words = tidy(post[1]!).split(' ');
      let head = '';
      if (words.length > 4 && /\d/.test(post[1]!)) head = words.splice(0, words.length - 2).join(' '); // "Flat 302 Sector 21 SBI ATM ke paas"
      out.landmark = cleanMark(words.join(' '));
      s = s.slice(0, post.index) + ' ' + head + ' , ' + s.slice(post.index + post[0].length);
    }
  }
  if (!out.landmark) delete out.landmark;

  const kept: string[] = [];
  for (const sentence of s.split(/[;\n।]|\.\s+|\.$/u)) for (let seg of sentence.split(',')) {
    seg = tidy(seg);
    for (let i = 0; i < 2; i++) for (const re of LEAD_IN) seg = tidy(seg.replace(re, ''));
    if (!seg || CITY.test(seg) || TIME_ONLY.test(seg) || new RegExp(`^${PIN_LABEL}?\\s*(?:hai|है|is)?$`, 'iu').test(seg) || (new RegExp('^' + PIN_LABEL, 'iu').test(seg) && !/\d/.test(seg))) continue;
    const cue = CUES.test(seg), digit = /\d/.test(seg);
    if (NOTE.test(seg) && !digit) continue;
    if (/^(?:my|the)?\s*(?:house|ghar\s*ka|flat)\s*(?:no|number|num)\b[^\d]*$/iu.test(seg)) continue;
    if (cue || digit || kept.length || need === 'line1' || need === 'address') kept.push(seg);
  }
  const line = kept.join(', ');
  if (line && !/^(?:hai|है|is|the|and|aur|a|yes|no|haan|ok|okay|sorry|correct|पिनकोड)$/iu.test(line)) {
    if (need === 'landmark' && !out.landmark && !/\d/.test(line)) out.landmark = cleanMark(line);
    else if (need === 'pincode' && !/\d/.test(line)) { /* chatter around a pincode */ }
    else out.line1 = line;
  }
  if (need === 'landmark' && !out.landmark && !out.line1 && !out.noLandmark) {
    const t = tidy(s);
    if (t && !NOTE.test(t) && t.split(' ').length <= 8 && !/[?]/.test(t)) out.landmark = cleanMark(t);
  }
  return out;
}
export const hasHouseNo = (line: string) => /\d/.test(line);
