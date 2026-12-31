const commonNames = {
  'محمد': 'Mohammad',
  'محمّد': 'Mohammad',
  'محمود':'Mahmoud',
  'علی': 'Ali',
  'رضا': 'Reza',
  'حسین': 'Hossein',
  'حسن': 'Hassan',
  'مهدی': 'Mehdi',
  'امیر': 'Amir',
  'امیرعلی': 'Amirali',
  'محمدرضا': 'Mohammadreza',
  'محمدحسین': 'Mohammadhossein',
  'فاطمه': 'Fatemeh',
  'زهرا': 'Zahra',
  'مریم': 'Maryam',
  'زینب': 'Zeinab',
  'سارا': 'Sara',
  'نرگس': 'Narges',
  'الهام': 'Elham',
  'نگار': 'Negar',
  'نازنین': 'Nazanin',
  'معصومه': 'Masoumeh',
  'سمیه': 'Somayeh',
  'مبینا': 'Mobina',
  'ریحانه': 'Reyhaneh',
  'حدیث': 'Hadis',
  'کوثر': 'Kowsar',
  'آرزو': 'Arezo',
  'آیدا': 'Aida',
  'پارسا': 'Parsa',
  'پرهام': 'Parham',
  'پوریا': 'Pouria',
  'سینا': 'Sina',
  'آرمان': 'Arman',
  'اشکان': 'Ashkan',
  'کیان': 'Kian',
  'بردیا': 'Bardia',
  'عرفان': 'Erfan',
  'ابوالفضل': 'Abolfazl',
  'مصطفی': 'Mostafa',
  'مجتبی': 'Mojtaba',
  'جواد': 'Javad',
  'اکبر': 'Akbar',
  'اصغر': 'Asghar',
  'اسماعیل': 'Esmaeil',
  'ابراهیم': 'Ebrahim',
  'یاسین': 'Yasin',
  'یوسف': 'Yousef',
  'مهدیه': 'Mahdieh',
  'هانیه': 'Hanieh',
  'حدیقه': 'Hadiyeh',
  'آتنا': 'Atena',
  'ترانه': 'Taraneh',
  'پریسا': 'Parisa',
  'لیلا': 'Leila',
  'الهه': 'Elaheh',
  'شبنم': 'Shabnam',
  'بهاره': 'Bahar',
  'مهسا': 'Mahsa',
  'مونا': 'Mona',
  'دنیا': 'Donya',
  'آوا': 'Ava',
  'یسنا': 'Yasna',
  'باران': 'Baran',
  'آرین': 'Arian', 'آریا': 'Arya', 'آرش': 'Arash', 'آراد': 'Arad',
  'آرمین': 'Armin', 'آبتین': 'Abtin', 'آروین': 'Arvin', 'آروشا': 'Arosha',
  'آیدین': 'Aidin', 'آیلین': 'Aylin', 'آیناز': 'Aynaz', 'آناهیتا': 'Anahita',
  'امید': 'Omid', 'امین': 'Amin', 'احسان': 'Ehsan', 'احمد': 'Ahmad',
  'ابوالحسن': 'Abolhassan', 'ابوطالب': 'Abutaleb', 'اکرام': 'Ekram',
  'بهنام': 'Behnam', 'بهرام': 'Bahram', 'بهزاد': 'Behzad', 'بهمن': 'Bahman',
  'بنیامین': 'Benyamin', 'برنا': 'Borna', 'بابک': 'Babak', 'بشیر': 'Bashir',
  'پژمان': 'Pezhman', 'پویان': 'Pouyan', 'پویـا': 'Pouya', 'پویا': 'Pouya',
  'پدرام': 'Pedram', 'پیمان': 'Peyman', 'پژوهش': 'Pezhuhesh',
  'تارا': 'Tara', 'ترنم': 'Taranom', 'تهمینه': 'Tahmineh',
  'جمال': 'Jamal', 'جلال': 'Jalal', 'جلیل': 'Jalil',
  'حامد': 'Hamed', 'حمید': 'Hamid', 'حمزه': 'Hamzeh', 'حبیب': 'Habib',
  'خدیجه': 'Khadijeh', 'خسرو': 'Khosrow', 'خلیل': 'Khalil',
  'داوود': 'Davoud', 'دانیال': 'Danial', 'دریا': 'Darya',
  'رامین': 'Ramin', 'رامتین': 'Ramtin', 'رامش': 'Ramesh', 'رحیم': 'Rahim',
  'رویا': 'Roya', 'روژان': 'Rozhan',
  'رعنا': 'Rana', 'راضیه': 'Razieh', 'راحله': 'Raheleh', 'ریحان': 'Reyhan',
  'سجاد': 'Sajjad', 'سعید': 'Saeed', 'سعیده': 'Saeedeh', 'سلمان': 'Salman',
  'سروش': 'Soroush', 'سامان': 'Saman', 'سام': 'Sam', 'سامیار': 'Samyar',
  'سپهر': 'Sepehr', 'سپیده': 'Sepideh', 'ستاره': 'Setareh', 'سحر': 'Sahar',
  'سمیرا': 'Samira', 'سمن': 'Saman', 'سودابه': 'Sudabeh', 'سنا': 'Sana',
  'شادی': 'Shadi', 'شایان': 'Shayan', 'شایسته': 'Shayesteh', 'شهرام': 'Shahram',
  'شهرزاد': 'Shahrzad', 'شکیبا': 'Shakiba', 'شیدا': 'Sheida', 'شیما': 'Shima',
  'صادق': 'Sadegh', 'صبا': 'Saba', 'صدیقه': 'Sedigheh',
  'طاهره': 'Tahereh', 'طناز': 'Tannaz', 'طهماسب': 'Tahmasb',
  'عادل': 'Adel', 'عباس': 'Abbas', 'عبدالله': 'Abdollah', 'عبدالرضا': 'Abdolreza',
  'عبدالرحمن': 'Abdolrahman', 'علیرضا': 'Alireza', 'علی‌رضا': 'Alireza',
  'علیاصغر': 'Aliasghar', 'علیمهدی': 'Alimehdi', 'عاطفه': 'Atefeh',
  'عسل': 'Asal', 'عذرا': 'Azra', 'عقیل': 'Aghil', 'عمار': 'Ammar',
  'غلامرضا': 'Gholamreza', 'غلامحسین': 'Gholamhossein', 'غزل': 'Ghazal',
  'فاطمه‌زهرا': 'Fatemeh Zahra', 'فرهاد': 'Farhad', 'فرزاد': 'Farzad',
  'فرزانه': 'Farzaneh', 'فرشته': 'Fereshteh', 'فرناز': 'Farnaz', 'فرهادعلی': 'Farhadali',
  'فرید': 'Farid', 'فریبا': 'Fariba', 'فروغ': 'Forough', 'فرگل': 'Fargol',
  'قاسم': 'Ghasem', 'قادر': 'Ghader', 'کیوان': 'Keyvan', 'کامران': 'Kamran',
  'کامیار': 'Kamyar', 'کیانا': 'Kiana', 'کیارش': 'Kiarash', 'کوروش': 'Kourosh',
  'کیومرث': 'Keyumars', 'کاوه': 'Kaveh', 'گلناز': 'Golnaz', 'گلاره': 'Golareh',
  'گلشن': 'Golshan', 'لاله': 'Laleh', 'لادن': 'Ladan', 'لیندا': 'Linda',
  'مجید': 'Majid', 'محسن': 'Mohsen', 'مرتضی': 'Morteza', 'مسعود': 'Masoud',
  'میلاد': 'Milad', 'مانی': 'Mani', 'ماهان': 'Mahan', 'مبین': 'Mobin',
  'مریم‌سادات': 'Maryam Sadat', 'مهتاب': 'Mahtab', 'مرضیه': 'Marzieh',
  'مژگان': 'Mozhgan', 'ملیکا': 'Melika', 'مینا': 'Mina', 'محدثه': 'Mohaddeseh',
  'محمدعلی': 'Mohammadalie', 'محمدامین': 'Mohammadamin', 'محمدصادق': 'Mohammadsadegh',
  'محمدمهدی': 'Mohammadmehdi', 'محمدجواد': 'Mohammadjavad',
  'محمدطاها': 'Mohammadtaha', 'محمدهادی': 'Mohammadhadi',
  'نازلی': 'Nazli', 'نازگل': 'Nazgol', 'نادر': 'Nader', 'نازنین‌زهرا': 'Nazanin Zahra',
  'ندا': 'Neda', 'نیکا': 'Nika', 'نیما': 'Nima', 'نیلوفر': 'Niloufar',
  'نیوشا': 'Niusha', 'نیایش': 'Niyayesh', 'نگین': 'Negin', 'نوید': 'Navid',
  'وحید': 'Vahid', 'وحیده': 'Vahideh', 'هدا': 'Hoda', 'هدی': 'Hoda',
  'هادی': 'Hadi', 'هاشم': 'Hashem', 'هلیا': 'Helia', 'هلن': 'Helen',
  'یعقوب': 'Yaghoub', 'یحیی': 'Yahya', 'یگانه': 'Yeganeh', 'یاسر': 'Yaser',
};

const familyNames = {
  'رضایی': 'Rezaei', 'رضائی': 'Rezaei', 'محمدی': 'Mohammadi', 'احمدی': 'Ahmadi',
  'حسینی': 'Hosseini', 'حسنی': 'Hassani', 'کریمی': 'Karimi', 'رحیمی': 'Rahimi',
  'موسوی': 'Mousavi', 'علوی': 'Alavi', 'جعفری': 'Jafari', 'صادقی': 'Sadeghi',
  'قاسمی': 'Ghasemi', 'امینی': 'Amini', 'اکبری': 'Akbari', 'نوری': 'Nouri',
  'مرادی': 'Moradi', 'نعمتی': 'Nemati', 'رستمی': 'Rostami', 'عباسی': 'Abbasi',
  'یوسفی': 'Yousefi', 'خدایی': 'Khodaei', 'حیدری': 'Heidari', 'شریفی': 'Sharifi',
  'سلیمانی': 'Soleimani', 'ابراهیمی': 'Ebrahimi', 'اسماعیلی': 'Esmaeili',
  'طاهری': 'Taheri', 'اکرامی': 'Ekarami', 'خلیلی': 'Khalili', 'رحمانی': 'Rahmani',
  'داوری': 'Davari', 'طالبی': 'Talebi', 'زارعی': 'Zarei', 'پورحسینی': 'Pourhosseini',
  'محمودی': 'Mahmoudi', 'یزدانی': 'Yazdani', 'نصیری': 'Nasiri', 'صفری': 'Safari',
  'جعفرزاده': 'Jafarzadeh', 'محمدزاده': 'Mohammadzadeh', 'علیزاده': 'Alizadeh',
  'رضازاده': 'Rezazadeh', 'حسین‌زاده': 'Hosseinzadeh', 'احمدپور': 'Ahmadpour',
  'محمدپور': 'Mohammadpour', 'علیپور': 'Alipour', 'حسین‌پور': 'Hosseinpour',
  'محمدی‌نیا': 'Mohammadinia', 'کریمیان': 'Karimian', 'رضوی': 'Razavi',
  'میرزایی': 'Mirzaei', 'کاظمی': 'Kazemi', 'محمودزاده': 'Mahmoudzadeh',
  'باقری': 'Bagheri', 'حاجی‌زاده': 'Hajizadeh', 'داوودی': 'Davoudi',
  'بهرامی': 'Bahrami', 'شمس': 'Shams', 'شریعتی': 'Shariati', 'فراهانی': 'Farahani',
  'فرهادی': 'Farhadi', 'جمشیدی': 'Jamshidi', 'عبدی': 'Abdi', 'مهدوی': 'Mahdavi',
  'سعیدی': 'Saeidi', 'بختیاری': 'Bakhtiari', 'رجبی': 'Rajabi', 'شیرازی': 'Shirazi',
};

const letters = {
  'ا': 'a', 'آ': 'a', 'ب': 'b', 'پ': 'p', 'ت': 't',
  'ث': 's', 'ج': 'j', 'چ': 'ch', 'ح': 'h', 'خ': 'kh',
  'د': 'd', 'ذ': 'z', 'ر': 'r', 'ز': 'z', 'ژ': 'zh',
  'س': 's', 'ش': 'sh', 'ص': 's', 'ض': 'z', 'ط': 't',
  'ظ': 'z', 'ع': '', 'غ': 'gh', 'ف': 'f', 'ق': 'gh',
  'ک': 'k', 'گ': 'g', 'ل': 'l', 'م': 'm', 'ن': 'n',
  'و': 'v', 'ه': 'h', 'ی': 'i', 'ئ': 'y',
};

function normalizeName(value) {
  return value.normalize('NFC').replace(/[يى]/g, 'ی').replace(/ك/g, 'ک')
    .replace(/[\u064B-\u065F\u0670\u200c\u200dـ]/g, '').trim();
}

const normalizedNames = Object.fromEntries(
  Object.entries({ ...commonNames, ...familyNames }).map(([key, value]) => [normalizeName(key), value]),
);
const nameParts = Object.keys(normalizedNames).sort((a, b) => b.length - a.length);

function knownCompound(word) {
  if (normalizedNames[word]) return normalizedNames[word];
  const suffixes = { 'زاده': 'zadeh', 'پور': 'pour', 'نیا': 'nia', 'فر': 'far' };
  for (const [suffix, english] of Object.entries(suffixes)) {
    if (word.endsWith(suffix)) {
      const root = normalizedNames[word.slice(0, -suffix.length)];
      if (root) return root.replace(/\s+/g, '') + english;
    }
  }
  const parts = [];
  let rest = word;
  while (rest) {
    const part = nameParts.find(key => rest.startsWith(key));
    if (!part) return undefined;
    parts.push(normalizedNames[part]);
    rest = rest.slice(part.length);
  }
  return parts.length ? parts.join('').toLowerCase().replace(/^./, c => c.toUpperCase()) : undefined;
}

function transliteratePersianName(input) {
  return normalizeName(input ?? '').split(/\s+/).filter(Boolean).map(word => {
    const known = knownCompound(word);
    if (known) return known;
    const fallback = [...word].map(char => letters[char] ?? (/[a-z]/i.test(char) ? char : '')).join('');
    return fallback.replace(/^./, c => c.toUpperCase());
  }).filter(Boolean).join(' ');
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { transliteratePersianName };
}
