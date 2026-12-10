# -*- coding: utf-8 -*-
"""Guess-game answer lexicon: 1000+ unique "fa|en|ru|category" triples.

Each answer is a distinct, safe, everyday concept.  Clue sentences per
category live in ``frames.py``; the generated entry combines the answer with
its category clues.  APPEND ONLY; uniqueness is asserted by the generator.
"""

from .lexicon import parse as _parse


def parse_words(block: str):
    out = []
    for line in block.strip().splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        fa, en, ru, cat = (p.strip() for p in line.split("|"))
        out.append((fa, en, ru, cat))
    return out


WORDS = parse_words(r"""
سگ|dog|собака|animal
گربه|cat|кошка|animal
اسب|horse|лошадь|animal
گاو|cow|корова|animal
گوسفند|sheep|овца|animal
بز|goat|коза|animal
خرگوش|rabbit|кролик|animal
موش|mouse|мышь|animal
فیل|elephant|слон|animal
شیر|lion|лев|animal
ببر|tiger|тигр|animal
خرس|bear|медведь|animal
گرگ|wolf|волк|animal
روباه|fox|лиса|animal
آهو|deer|олень|animal
میمون|monkey|обезьяна|animal
کانگورو|kangaroo|кенгуру|animal
پاندا|panda|панда|animal
پنگوئن|penguin|пингвин|animal
خرس قطبی|polar bear|белый медведь|animal
زرافه|giraffe|жираф|animal
گورخر|zebra|зебра|animal
کرگدن|rhino|носорог|animal
اسب آبی|hippo|бегемот|animal
تمساح|crocodile|крокодил|animal
مار|snake|змея|animal
مارمولک|lizard|ящерица|animal
لاک‌پشت|turtle|черепаха|animal
قورباغه|frog|лягушка|animal
عنکبوت|spider|паук|animal
حلزون|snail|улитка|animal
سنجاب|squirrel|белка|animal
جوجه‌تیغی|hedgehog|ёж|animal
موش خرما|hamster|хомяк|animal
خوک|pig|свинья|animal
الاغ|donkey|осёл|animal
شتر|camel|верблюд|animal
لاما|llama|лама|animal
اسب دریایی|seahorse|морской конёк|animal
نهنگ|whale|кит|animal
دلفین|dolphin|дельфин|animal
کوسه|shark|акула|animal
اختاپوس|octopus|осьминог|animal
ماهی|fish|рыба|animal
ستاره دریایی|starfish|морская звезда|animal
صدف|shell|раковина|animal
چتر دریایی|jellyfish|медуза|animal
خرچنگ|crab|краб|animal
میگو|shrimp|креветка|animal
لاک‌پشت دریایی|sea turtle|морская черепаха|animal
پنگوئن امپراتور|emperor penguin|императорский пингвин|animal
سگ آبی|beaver|бобёр|animal
گراز|boar|кабан|animal
گوزن|elk|лось|animal
پلنگ|leopard|леопард|animal
یوزپلنگ|cheetah|гепард|animal
اسب وحشی|mustang|мустанг|animal
بز کوهی|ibex|ибекс|animal
خرگوش صحرایی|hare|заяц|animal
موش کور|mole|крот|animal
اردک|duck|утка|animal
غاز|goose|гусь|animal
مرغ|chicken|курица|animal
خروس|rooster|петух|animal
بوقلمون|turkey|индейка|animal
شترمرغ|ostrich|страус|animal
طوطی|parrot|попугай|bird
عقاب|eagle|орёل|bird
شاهین|hawk|ястреб|bird
جغد|owl|сова|bird
کلاغ|crow|ворона|bird
گنجشک|sparrow|воробей|bird
قناری|canary|канарейка|bird
فلامینگو|flamingo|фламинго|bird
پلیکان|pelican|пеликан|bird
مرغ مگس‌خوار|hummingbird|колибри|bird
قو|swan|лебедь|bird
لک‌لک|stork|аист|bird
کبوتر|pigeon|голубь|bird
بلدرچین|quail|перепёлка|bird
توکای|thrush|дрозд|bird
سهره|finch|вьюрок|bird
زاغ|jackdaw|галка|bird
مرغ دریایی|seagull|чайка|bird
پلیکان سفید|white pelican|белый пеликан|bird
شاه‌ماهی|salmon|лосось|sea
ماهی قرمز|goldfish|золотая рыбка|sea
ماهی مرکب|squid|кальмар|sea
ستاره دریایی آبی|blue starfish|синяя морская звезда|sea
صدف مروارید|pearl shell|жемчужная раковина|sea
اسب دریایی کوچک|dwarf seahorse|карликовый конёк|sea
لاک‌پشت سبز|green turtle|зелёная черепаха|sea
دلقک ماهی|clownfish|рыба-клоун|sea
ماهی پرنده|flying fish|летучая рыба|sea
مار دریایی|sea snake|морская змея|sea
ستاره شنی|sand dollar|морской ёж|sea
اسفنج دریایی|sea sponge|морская губка|sea
پلانکتون|plankton|планктон|sea
مرجان|coral|коралл|sea
صخره مرجانی|coral reef|коралловый риф|sea
زنبور|bee|пчела|insect
پروانه|butterfly|бабочка|insect
پشه|mosquito|комар|insect
مگس|fly|муха|insect
مورچه|ant|муравей|insect
سوسک|beetle|жук|insect
کک|flea|блоха|insect
جیرجیرک|cricket|сверчок|insect
کرم ابریشم|silkworm|шелкопряд|insect
عنکبوت کوچک|little spider|паучок|insect
سنجاقک|dragonfly|стрекоза|insect
ملخ|grasshopper|кузнечик|insect
سیب|apple|яблоко|fruit
موز|banana|банан|fruit
پرتقال|orange|апельсин|fruit
لیمو|lemon|лимон|fruit
انگور|grapes|виноград|fruit
هندوانه|watermelon|арбуз|fruit
خربزه|melon|дыня|fruit
توت‌فرنگی|strawberry|клубника|fruit
تمشک|raspberry|малина|fruit
بلوبری|blueberry|черника|fruit
گیلاس|cherry|вишня|fruit
آلبالو|sour cherry|черешня|fruit
انار|pomegranate|гранат|fruit
انجیر|fig|инжир|fruit
خرما|date|финик|fruit
کیوی|kiwi|киви|fruit
آناناس|pineapple|ананас|fruit
انبه|mango|манго|fruit
آووکادو|avocado|авокадо|fruit
نارگیل|coconut|кокос|fruit
آلو|plum|слива|fruit
هلو|peach|персик|fruit
زردآلو|apricot|абрикос|fruit
به|quince|айва|fruit
گلابی|pear|груша|fruit
بهارنارنج|orange blossom|цветок апельсина|fruit
توت|mulberry|шелковица|fruit
خرمالو|persimmon|хурма|fruit
گریپ‌فروت|grapefruit|грейпфрут|fruit
نارنگی|mandarin|мандарин|fruit
آلوئه‌ورا|aloe|алоэ|fruit
فندق|hazelnut|фундук|fruit
گردو|walnut|грецкий орех|fruit
بادام|almond|миндаль|fruit
پسته|pistachio|фисташка|fruit
کشمش|raisin|изюм|fruit
زیتون|olive|олива|fruit
خیار|cucumber|огурец|vegetable
گوجه‌فرنگی|tomato|помидор|vegetable
سیب‌زمینی|potato|картофель|vegetable
پیاز|onion|лук|vegetable
هویج|carrot|морковь|vegetable
فلفل دلمه‌ای|bell pepper|болгарский перец|vegetable
بادمجان|eggplant|баклажан|vegetable
کدو|zucchini|кабачок|vegetable
اسفناج|spinach|шпинат|vegetable
کاهو|lettuce|латук|vegetable
کلم|cabbage|капуста|vegetable
گل‌کلم|cauliflower|цветная капуста|vegetable
بروکلی|broccoli|брокколи|vegetable
نخود|chickpea|нут|vegetable
لوبیا|beans|фасоль|vegetable
عدس|lentil|чечевица|vegetable
ذرت|corn|кукуруза|vegetable
کرفس|celery|сельдерей|vegetable
ترخون|tarragon|тархун|vegetable
جعفری|parsley|петрушка|vegetable
نعنا|mint|мята|vegetable
ریحان|basil|базилик|vegetable
شنبلیله|fenugreek|пажитник|vegetable
سیر|garlic|чеснок|vegetable
زنجبیل|ginger|имбирь|vegetable
فلفل قرمز|chili pepper|острый перец|vegetable
بامیه|okra|окра|vegetable
شلغم|turnip|репа|vegetable
چغنق|beet|свёкла|vegetable
رباری|artichoke|артишок|vegetable
کنگر|thistle|чертополох|vegetable
کلم پیچ|brussels sprouts|брюссельская капуста|vegetable
برنج|rice|рис|dish
نان|bread|хлеб|dish
پلو|pilaf|плов|dish
خورش|stew|рагу|dish
کباب|kebab|кебаб|dish
قورمه‌سبزی|herb stew|зелёное рагу|dish
قیمه|split-pea stew|рагу с горохом|dish
فسنجان|pomegranate stew|рагу с гранатом|dish
زرشک‌پلو|barberry rice|рис с барбарисом|dish
لوبیاپلو|bean rice|рис с фасолью|dish
آبگوشت|broth soup|бульон|dish
سوپ|soup|суп|dish
سالاد|salad|салат|dish
سالاد شیرازی|Shirazi salad|салат Ширази|dish
ماست و خیار|yogurt cucumber|огурцы с йогуртом|dish
کشک‌بادمجان|eggplant dip|баклажанная икра|dish
میرزاقاسمی|smoked eggplant dish|блюдо из баклажанов|dish
عدس‌پلو|lentil rice|чечевичный плов|dish
کوفته|meatballs|тефтели|dish
دل و جگر|grilled liver|печень на гриле|dish
جوجه‌کباب|chicken kebab|куриный кебаб|dish
کتلت|cutlet|котлета|dish
کوکو|herb frittata|яичница с зеленью|dish
خاگینه|egg souffle|яичный суфле|dish
املت|omelette|омлет|dish
پیتزا|pizza|пицца|dish
ساندویچ|sandwich|сэндвич|dish
برگر|burger|бургер|dish
پاستا|pasta|паста|dish
سوشی|sushi|суши|dish
رامن|ramen|рамен|dish
فلافل|falafel|фалафель|dish
همبرگر|hamburger|гамбургер|dish
املت گوجه‌فرنگی|tomato omelette|омлет с помидорами|dish
خوراک لوبیا|bean dish|фасолевое рагу|dish
آش|thick soup|густой суп|dish
آش رشته|noodle soup|лапшиный суп|dish
کله‌پاچه|head and hooves dish|хаш|dish
نان سنگک|sangak bread|хлеб сангак|dish
نان بربری|barbari bread|хлеб барбари|dish
نان تافتون|taftoon bread|хлеб тафтон|dish
شله‌زرد|saffron pudding|сафрановый пудинг|dessert
فالوده|shaved ice dessert|фалуде|dessert
بستنی|ice cream|мороженое|dessert
بستنی سنتی|traditional ice cream|традиционное мороженое|dessert
کیک|cake|торт|dessert
شیرینی|pastry|пирожное|dessert
باقلوا|baklava|бахлава|dessert
گز|gaz candy|газ|dessert
سوهان|sohan candy|сохан|dessert
پولکی|brittle candy|ириска|dessert
نقل|nougat candy|нуга|dessert
کلوچه|cookie|печенье|dessert
دونات|doughnut|пончик|dessert
پنکیک|pancake|блинчик|dessert
وافل|waffle|вафля|dessert
دسر شکلاتی|chocolate dessert|шоколадный десерт|dessert
ترایفل|trifle|трифл|dessert
پودینگ|pudding|пудинг|dessert
ژله|jelly|желе|dessert
کرم‌کارامل|creme caramel|крем-карамель|dessert
تیرامیسو|tiramisu|тирамису|dessert
بستنی یخی|popsicle|фруктовый лёд|dessert
شیربرنج|milk rice|молочный рис|dessert
کاچی|halwa pudding|халва-пудинг|dessert
مربا|jam|варенье|dessert
عسل|honey|мёд|dessert
چای|tea|чай|drink
قهوه|coffee|кофе|drink
اسپرسو|espresso|эспрессо|drink
کاپوچینو|cappuccino|капучино|drink
لاته|latte|латте|drink
شیر|milk|молоко|drink
شیرکاکائو|hot chocolate|горячий шоколاد|drink
آب پرتقال|orange juice|апельсиновый сок|drink
آب سیب|apple juice|яблочный сок|drink
آب انار|pomegranate juice|гранатовый сок|drink
لیموناد|lemonade|лимонад|drink
نوشابه|soda|газировка|drink
دوغ|doogh drink|ауран|drink
عرق‌بهارنارنج|orange blossom drink|апельсиновая вода|drink
قهوه ترک|Turkish coffee|турецкий кофе|drink
هات‌چاکلت|hot cocoa|какао|drink
آب معدنی|mineral water|минеральная вода|drink
شربت سکنجبین|sekanjabin syrup|сироп секанджабин|drink
شربت به‌لیمو|lemon verbena drink|напиток из вербены|drink
چای سبز|green tea|зелёный чай|drink
دارچین|cinnamon|корица|spice
زعفران|saffron|шафран|spice
زردچوبه|turmeric|куркума|spice
فلفل سیاه|black pepper|чёрный перец|spice
پاپریکا|paprika|паприка|spice
هل|cardamom|кардамон|spice
دارچین چوبی|cinnamon stick|палочка корицы|spice
میخک|clove|гвоздика|spice
زیره|cumin|зира|spice
گشنیز|coriander|кориандр|spice
آویشن|thyme|тимьян|spice
رزماری|rosemary|розмарин|spice
ایران|Iran|Иран|country
ترکیه|Turkey|Турция|country
روسیه|Russia|Россия|country
آلمان|Germany|Германия|country
فرانسه|France|Франция|country
ایتالیا|Italy|Италия|country
اسپانیا|Spain|Испания|country
ژاپن|Japan|Япония|country
چین|China|Китай|country
هند|India|Индия|country
برزیل|Brazil|Бразилия|country
کانادا|Canada|Канада|country
استرالیا|Australia|Австралия|country
مصر|Egypt|Египет|country
یونان|Greece|Греция|country
سوئد|Sweden|Швеция|country
نروژ|Norway|Норвегия|country
سوئیس|Switzerland|Швейцария|country
هلند|Netherlands|Нидерланды|country
پرتغال|Portugal|Португалия|country
مکزیک|Mexico|Мексика|country
آرژانتین|Argentina|Аргентина|country
شیلی|Chile|Чили|country
مراکش|Morocco|Марокко|country
امارات|UAE|ОАЭ|country
تایلند|Thailand|Таиланд|country
ویتنام|Vietnam|Вьетнам|country
کره جنوبی|South Korea|Южная Корея|country
اندونزی|Indonesia|Индонезия|country
فنلاند|Finland|Финляндия|country
اتریش|Austria|Австрия|country
لهستان|Poland|Польша|country
بلژیک|Belgium|Бельгия|country
اسکاتلند|Scotland|Шотландия|country
ایرلند|Ireland|Ирландия|country
نیوزیلند|New Zealand|Новая Зеландия|country
کره شمالی|North Korea|Северная Корея|country
پرو|Peru|Перу|country
کلمبیا|Colombia|Колумбия|country
مجارستان|Hungary|Венгрия|country
اوکراین|Ukraine|Украина|country
رومانی|Romania|Румыния|country
صربستان|Serbia|Сербия|country
قزاقستان|Kazakhstan|Казахстан|country
برج میلاد|Milad Tower|башня Милад|landmark
برج ایفل|Eiffel Tower|Эйфелева башня|landmark
تخت جمشید|Persepolis|Персеполь|landmark
میدان نقش‌جهان|Naqsh-e Jahan Square|площадь Накш-е Джахан|landmark
کلیسای نوتردام|Notre-Dame|Нотр-Дам|landmark
کولوسئوم|Colosseum|Колизей|landmark
ماچوپیچو|Machu Picchu|Мачу-Пикчу|landmark
دیوار چین|Great Wall|Великая Китайская стена|landmark
تاج محل|Taj Mahal|Тадж-Махал|landmark
اهرام مصر|Pyramids of Giza|пирамиды Гизы|landmark
کلیسای سنت باسیل|Saint Basil's Cathedral|Собор Василия Блаженного|landmark
آکروپولیس|Acropolis|Акрополь|landmark
کاخ ورسای|Palace of Versailles|Версаль|landmark
موزه لوور|Louvre Museum|Лувр|landmark
میدان سرخ|Red Square|Красная площадь|landmark
برج پیزا|Leaning Tower of Pisa|Пизанская башня|landmark
سنترال پارک|Central Park|Сентрал-парк|landmark
پل گلدن‌گیت|Golden Gate Bridge|мост Золотые Ворота|landmark
استونهنج|Stonehenge|Стоунхендж|landmark
شهر ممنوعه|Forbidden City|Запретный город|landmark
پترا|Petra|Петра|landmark
کانال ونیز|Venice Canals|каналы Венеции|landmark
آبشار نیاگارا|Niagara Falls|Ниагарский водопад|landmark
دریاچه ارومیه|Lake Urmia|озеро Урмия|landmark
دکتر|doctor|врач|job
مهندس|engineer|инженер|job
معلم|teacher|учитель|job
پرستار|nurse|медсестра|job
آشپز|chef|повар|job
نقاش|painter|художник|job
نویسنده|writer|писатель|job
روزنامه‌نگار|journalist|журналист|job
عکاس|photographer|фотограф|job
بازیگر|actor|актёр|job
خواننده|singer|певец|job
نوازنده|musician|музыкант|job
رقصنده|dancer|танцор|job
ورزشکار|athlete|спортсмен|job
مربی|coach|тренер|job
دانشمند|scientist|учёный|job
فیزیک‌دان|physicist|физик|job
شیمیدان|chemist|химик|job
زیست‌شناس|biologist|биолог|job
اخترشناس|astronomer|астроном|job
خلبان|pilot|пилот|job
مهمان‌دار|flight attendant|стюардесса|job
راننده|driver|водитель|job
آتش‌نشان|firefighter|пожарный|job
پلیس|police officer|полицейский|job
قاضی|judge|судья|job
وکیل|lawyer|адвокат|job
حسابدار|accountant|бухгалтер|job
بانکدار|banker|банкир|job
فروشنده|salesperson|продавец|job
مغازه‌دار|shopkeeper|владелец магазина|job
نجار|carpenter|плотник|job
آهنگر|blacksmith|кузнец|job
برق‌کار|electrician|электрик|job
لوله‌کش|plumber|сантехник|job
مکانیک|mechanic|механик|job
خیاط|tailor|портной|job
آرایشگر|hairdresser|парикмахер|job
گل‌فروش|florist|флорист|job
کتاب‌فروش|bookseller|продавец книг|job
کتابدار|librarian|библиотекарь|job
باغبان|gardener|садовник|job
کشاورز|farmer|фермер|job
ماهیگیر|fisherman|рыбак|job
دامپزشک|veterinarian|ветеринар|job
داروساز|pharmacist|фармацевт|job
دندان‌پزشک|dentist|стоматолог|job
جراح|surgeon|хирург|job
روانشناس|psychologist|психолог|job
مددکار|social worker|социальный работник|job
مترجم|translator|переводчик|job
راهنمای گردشگری|tour guide|гид|job
هتل‌دار|hotel manager|управлятель отеля|job
خلبان دریایی|sailor|моряк|job
ماشین‌ساز|machinist|станочник|job
طراح داخلی|interior designer|дизайнер интерьера|job
طراح مد|fashion designer|модельер|job
برنامه‌نویس|programmer|программист|job
گرافیست|graphic designer|графический дизайнер|job
مدیر پروژه|project manager|менеджер проектов|job
بازاریاب|marketer|маркетолог|job
سردبیر|editor|редактор|job
صداگذار|sound designer|звукорежиссёр|job
فوتبال|football|футбол|sport
بسکتبال|basketball|баскетбол|sport
والیبال|volleyball|волейбол|sport
تنیس|tennis|теннис|sport
بدمینتون|badminton|бадминтон|sport
پینگ‌پنگ|table tennis|настольный теннис|sport
شنا|swimming|плавание|sport
دویدن|running|бег|sport
وزنه‌برداری|weightlifting|тяжёлая атлетика|sport
بوکس|boxing|бокс|sport
جودو|judo|дзюдо|sport
کاراته|karate|карате|sport
تکواندو|taekwondo|тхэквондо|sport
شمشیربازی|fencing|фехтование|sport
تیراندازی|shooting|стрельба|sport
کشتی|wrestling|борьба|sport
ژیمناستیک|gymnastics|гимнастика|sport
اسکیت|skating|конькобежный спорт|sport
اسکی|skiing|лыжный спорт|sport
اسنوبورد|snowboarding|сноуборд|sport
دوچرخه‌سواری|cycling|велоспорт|sport
قایقرانی|rowing|гребля|sport
سوارکاری|horse riding|верховая езда|sport
شطرنج|chess|шахматы|sport
گلف|golf|гольф|sport
بیسبال|baseball|бейсбол|sport
هاکی|hockey|хоккей|sport
اسکواش|squash|сквош|sport
فوتبال ساحلی|beach football|пляжный футбол|sport
کوهنوردی|mountaineering|альпинизм|sport
پیانو|piano|пианино|instrument
گیتار|guitar|гитара|instrument
ویولن|violin|скрипка|instrument
فلوت|flute|флейта|instrument
تار|tar instrument|тар|instrument
سه‌تار|setar instrument|сетар|instrument
سنتور|santur instrument|сантур|instrument
کمانچه|kamancheh instrument|каманче|instrument
دف|daf drum|даф|instrument
تنبک|tombak drum|томбак|instrument
عود|oud instrument|уд|instrument
هارپ|harp|арфа|instrument
ترومپت|trumpet|труба|instrument
ساکسوفون|saxophone|саксофон|instrument
درام|drums|барабаны|instrument
گیتار بیس|bass guitar|бас-гитара|instrument
آکوردئون|accordion|аккордеон|instrument
ویولنسل|cello|виолончель|instrument
کلارینت|clarinet|кларнет|instrument
ارگ|organ|орган|instrument
ریاضی|math|математика|school
فیزیک|physics|физика|school
شیمی|chemistry|химия|school
زیست‌شناسی|biology|биология|school
ادبیات|literature|литература|school
تاریخ|history|история|school
جغرافیا|geography|география|school
هنر|art|рисование|school
ورزش|physical education|физкультура|school
کامپیوتر|computer class|информатика|school
زبان انگلیسی|English class|английский язык|school
فلسفه|philosophy class|философия|school
ماشین|car|автомобиль|vehicle
دوچرخه|bicycle|велосипед|vehicle
موتور|motorcycle|мотоцикл|vehicle
اتوبوس|bus|автобус|vehicle
قطار|train|поезд|vehicle
هواپیما|airplane|самолёт|vehicle
کشتی|ship|корабль|vehicle
قایق|boat|лодка|vehicle
مترو|metro|метро|vehicle
تاکسی|taxi|такси|vehicle
ون|van|фургон|vehicle
کامیون|truck|грузовик|vehicle
تریلی|trailer truck|фура|vehicle
تراموا|tram|трамвай|vehicle
کشتی بادبانی|sailboat|парусник|vehicle
جت اسکی|jet ski|гидроцикл|vehicle
آمبولانس|ambulance|скорая помощь|vehicle
ماشین آتش‌نشانی|fire engine|пожарная машина|vehicle
ماشین پلیس|police car|полицейская машина|vehicle
بالگرد|helicopter|вертолёт|vehicle
اسکوتر|scooter|самокат|vehicle
ریکشا|rickshaw|рикша|vehicle
زیردریایی|submarine|подводная лодка|vehicle
گاری|cart|телега|vehicle
کالسکه|carriage|карета|vehicle
پیراهن|shirt|рубашка|clothing
شلوار|trousers|брюки|clothing
کت|jacket|пиджак|clothing
پالتو|coat|пальто|clothing
ژاکت|sweater|свитер|clothing
تی‌شرت|t-shirt|футболка|clothing
شلوار جین|jeans|джинсы|clothing
دامن|skirt|юбка|clothing
لباس مجلسی|dress|платье|clothing
کراوات|tie|галстук|clothing
پیراهن یقه‌دار|polo shirt|поло|clothing
هودی|hoodie|худи|clothing
کاپشن|puffer jacket|пуховик|clothing
بارانی|raincoat|дождевик|clothing
چکمه|boots|сапоги|clothing
کفش ورزشی|sneakers|кроссовки|clothing
کفش رسمی|dress shoes|классические туфли|clothing
دمپایی|slippers|тапочки|clothing
کلاه|hat|шляпа|clothing
کلاه بافت|beanie|шапка|clothing
شال|scarf|шарф|clothing
دستکش|gloves|перчатки|clothing
جوراب|socks|носки|clothing
عینک آفتابی|sunglasses|солнечные очки|clothing
کمربند|belt|ремень|clothing
روسری|headscarf|платок|clothing
مایو|swimsuit|купальник|clothing
لباس خواب|pajamas|пижама|clothing
میز|table|стол|home
صندلی|chair|стул|home
تخت|bed|кровать|home
کاناپه|sofa|диван|home
کمد|wardrobe|шкаф для одежды|home
قفسه کتاب|bookshelf|книжная полка|home
آینه|mirror|зеркало|home
فرش|carpet|ковёр|home
پرده|curtain|штора|home
لوستر|chandelier|люстра|home
چراغ مطالعه|desk lamp|настольная лампа|home
گلدان|flower pot|цветочный горшок|home
ساعت دیواری|wall clock|настенные часы|home
پتو|blanket|одеяло|home
بالش|pillow|подушка|home
تشک|matress|матрас|home
پشتی|cushion|подушка для сидения|home
جاکفشی|shoe rack|обувница|home
پادری|doormat|коврик|home
سینک|sink|раковина|home
وان|bathtub|ванна|home
توالت|toilet|туалет|home
شیرآلات|faucets|смесители|home
کلید برق|light switch|выключатель|home
پریز|electrical socket|розетка|home
بخاری|heater|обогреватель|home
کولر|air conditioner|кондиционер|home
پنکه|fan|вентилятор|home
جاروبرقی|vacuum cleaner|пылесос|home
ماشین لباسشویی|washing machine|стиральная машина|home
یخچال|fridge|холодильник|home
اجاق گاز|stove|плита|home
مایکروویو|microwave|микроволновка|home
توستر|toaster|тостер|home
کتری|kettle|чайник|home
قوری|teapot|заварочный чайник|home
قابلمه|pot|кастрюля|home
ماهیتابه|frying pan|сковорода|home
چاقو|knife|нож|home
تخته آشپزخانه|cutting board|разделочная доска|home
لیوان|glass|стакан|home
فنجان|cup|чашка|home
بشقاب|plate|тарелка|home
کاسه|bowl|миска|home
قاشق|spoon|ложка|home
چنگال|fork|вилка|home
نمک‌دان|salt shaker|солонка|home
سبد|basket|корзина|home
چای‌ساز|tea maker|чайник с подогревом|home
همزن|mixer|миксер|home
آبمیوه‌گیری|juicer|соковыжималка|home
جارو|broom|веник|home
سطل زباله|trash bin|мусорное ведро|home
دستمال|napkin|салфетка|home
چسب نواری|adhesive tape|клейкая лента|home
چراغ قوه|flashlight|фонарик|home
نردبان|ladder|лестница|home
چتر|umbrella|зонт|home
کوله‌پشتی|backpack|рюкзак|home
چمدان|suitcase|чемодан|home
کیف پول|wallet|кошелёк|home
دسته‌کلید|keychain|брелок|home
گوشی موبایل|mobile phone|мобильный телефон|electronic
لپ‌تاپ|laptop|ноутбук|electronic
تبلت|tablet|планшет|electronic
هدفون|headphones|наушники|electronic
اسپیکر|speaker|колонка|electronic
دوربین|camera|камера|electronic
تلویزیون|television|телевизор|electronic
کنسول بازی|game console|игровая приставка|electronic
ساعت هوشمند|smartwatch|смарт-часы|electronic
شارژر|charger|зарядка|electronic
پاوربانک|power bank|повербанк|electronic
ماوس|mouse device|мышь|electronic
کیبورد|keyboard|клавиатура|electronic
مانیتور|monitor|монитор|electronic
پرینتر|printer|принтер|electronic
اسکنر|scanner|сканер|electronic
دوربین فیلمبرداری|video camera|видеокамера|electronic
پروژکتور|projector|проектор|electronic
مودم|modem|модем|electronic
هارد اکسترنال|external hard drive|внешний диск|electronic
کارت حافظه|memory card|карта памяти|electronic
هندزفری|earphones|затычки|electronic
کوه|mountain|гора|nature
دریا|sea|море|nature
دریاچه|lake|озеро|nature
رودخانه|river|река|nature
آبشار|waterfall|водопад|nature
جنگل|forest|лес|nature
دشت|plain|равнина|nature
بیابان|desert|пустыня|nature
جزیره|island|остров|nature
ساحل|beach|пляж|nature
غار|cave|пещера|nature
دره|valley|долина|nature
تپه|hill|холм|nature
صخره|rock|скала|nature
آتشفشان|volcano|вулкан|nature
یخچال طبیعی|glacier|ледник|nature
مرداب|swamp|болото|nature
چشمه|spring|родник|nature
آبگیر|pond|пруд|nature
خلیج|bay|залив|nature
تنگه|strait|пролив|nature
دشت گل|flower field|цветочное поле|nature
مزارع|farmland|поля|nature
باغ میوه|orchard|сад|nature
درختچه|bush|куст|nature
سنگریزه|pebble|галька|nature
خاک|soil|почва|nature
ابر|cloud|облако|sky
باران|rain|дождی|sky
برف|snow|снег|sky
مه|fog|тумان|sky
رعد و برق|thunderstorm|гроза|sky
رنگین‌کمان|rainbow|радуга|sky
ستاره|star|звезда|sky
ماه|moon|луна|sky
خورشید|sun|солнце|sky
شبنم|dew|роса|sky
تگرگ|hail|град|sky
باد|wind|ветер|sky
سیاره|planet|планета|space
ماه|moon|луна|space
مریخ|Mars|Марс|space
مشتری|Jupiter|Юпитер|space
زحل|Saturn|Сатурн|space
زهره|Venus|Венера|space
عطارد|Mercury|Меркурий|space
اخترک|asteroid|астероид|space
دنباله‌دار|comet|комета|space
کهکشان|galaxy|галактика|space
سحابی|nebula|туманность|space
ماهواره|satellite|спутник|space
موشک|rocket|ракета|space
ایستگاه فضایی|space station|космическая станция|space
گل رز|rose|роза|flower
لاله|tulip|тюльпан|flower
یاس|jasmine|жасмин|flower
نرگس|narcissus|нарцисс|flower
آفتابگردان|sunflower|подсолнух|flower
بنفشه|violet|фиалка|flower
مریم|marigold|бархатцы|flower
داودی|chrysanthemum|хризантема|flower
ارکیده|orchid|орхидея|flower
نیلوفر|lotus|лотос|flower
اسطوخودوس|lavender|лаванда|flower
گل‌آفتابی|daisy|ромашка|flower
گل ناز|portulaca|портулак|flower
شکوفه گیلاس|cherry blossom|цветок сакуры|flower
گل پامچال|primrose|первоцвет|flower
گل مینا|cornflower|василёк|flower
گل محمدی|damask rose|дамасская роза|flower
گل اقاقیا|acacia flower|акация|flower
بید|willow|ива|tree
بلوط|oak|дуб|tree
کاج|pine|сосна|tree
نخل|palm tree|пальма|tree
افرا|maple|клён|tree
توت|mulberry tree|шелковица|tree
گردو|walnut tree|грецкий орех|tree
سرو|cypress|кипарис|tree
صنوبر|poplar|тополь|tree
زبان‌گنجشک|ash tree|ясень|tree
فندق|hazelnut tree|лещина|tree
راش|beech|бук|tree
گل‌آرایی|flower arranging|флористика|hobby
آشپزی|cooking|готовка|hobby
نقاشی|painting|рисование|hobby
عکاسی|photography|фотография|hobby
باغبانی|gardening|садоводство|hobby
کتاب‌خوانی|reading|чтение|hobby
نوشتن|writing|написание текстов|hobby
دوزیست|embroidery|вышивание|hobby
بافتنی|knitting|вязание|hobby
چرم‌دوزی|leather craft|кожевенное дело|hobby
سرامیک‌سازی|pottery|керамика|hobby
شمع‌سازی|candle making|свечеварение|hobby
صابون‌سازی|soap making|мыловарение|hobby
جواهرسازی|jewelry making|ювелирное дело|hobby
کاغذتاخانی|origami|оригами|hobby
ماکت‌سازی|model building|моделизм|hobby
بازی‌های ویدیویی|video games|видеоигры|hobby
بازی‌های فکری|board games|настольные игры|hobby
شطرنج|chess|шахматы|hobby
ماهیگیری|fishing|рыбалка|hobby
کوهنوردی|hiking|походы|hobby
کمپینگ|camping|кемпинг|hobby
دوچرخه‌سواری|cycling|велоспорт|hobby
دویدن|running|бег|hobby
شنا|swimming|плавание|hobby
یوگا|yoga|йога|hobby
رقص|dance|танцы|hobby
آواز|singing|пение|hobby
ساز زدن|playing music|музыка|hobby
گوش دادن به موزیک|listening to music|слушать музыку|hobby
فیلم دیدن|watching films|смотреть фильмы|hobby
سفرنامه‌نویسی|travel writing|путевые заметки|hobby
ستاره‌شناسی|stargazing|астрономия|hobby
پرنده‌نگری|birdwatching|наблюдение за птицами|hobby
ورزش‌های رزمی|martial arts|боевые искусства|hobby
تئاتر|theatre|театр|hobby
کلکسیونری|collecting|коллекционирование|hobby
بازی‌های ورق|card games|карточные игры|hobby
پازل|puzzles|пазлы|hobby
بلاگ‌نویسی|blogging|блогинг|hobby
ویدیوسازی|video making|создание видео|hobby
گیتار|guitar|гитара|hobby
پیانو|piano|пианино|hobby
خطاطی|calligraphy|каллиграфия|hobby
سینما|cinema|кино|art
تئاتر|theatre|театр|art
موزه|museum|музей|art
گالری هنری|art gallery|галерея|art
نقاشی رنگ روغن|oil painting|масляная живопись|art
آبرنگ|watercolor|акварель|art
طراحی|drawing|рисунок|art
پیکرتراشی|sculpture|скульптура|art
عکاسی هنری|art photography|художественная фотография|art
کولاژ|collage|коллаж|art
گرافیک|graphics|графика|art
انیمیشن|animation|анимация|art
فیلم کوتاه|short film|короткометражка|art
مستند|documentary|документальный фильм|art
موسیقی کلاسیک|classical music|классическая музыка|art
جَز|jazz|джаз|art
موسیقی سنتی|traditional music|народная музыка|art
پاپ|pop music|поп-музыка|art
راک|rock music|рок|art
موسیقی الکترونیک|electronic music|электронная музыка|art
پادکست|podcast|подкаست|art
کتاب صوتی|audiobook|аудиокتاب|art
مجله|magazine|журнал|art
رمان|novel|роман|art
داستان کوتاه|short story|рассказ|art
شعر|poetry|поэзия|art
نمایشنامه|play script|пьеса|art
آچار|wrench|ключ|tool
پیچ‌گوشتی|screwdriver|отвёртка|tool
چکش|hammer|молоток|tool
اره|saw|пила|tool
متر|tape measure|рулетка|tool
تراز|spirit level|уровень|tool
انبردستی|pliers|плоскогубцы|tool
دریل|drill|дрель|tool
میخ|nail|гвоздь|tool
پیچ|screw|шуруп|tool
چسب|glue|клей|tool
رنگ|paint|краска|tool
قلمو|paint brush|кисть|tool
تخته رنگ|palette|палитра|tool
منگنه|stapler|степлер|tool
قیچی|scissors|ножницы|tool
خط‌کش|ruler|линейка|tool
پرگار|compass|циркуль|tool
میز ناهارخوری|dining table|обеденный стол|furniture
صندلی راکینگ|rocking chair|качалка|furniture
تخت دو نفره|double bed|двухместная кровать|furniture
مبل تکی|armchair|кресло|furniture
کتابخانه|bookcase|книжный шкаф|furniture
میز تحریر|desk|письменный стол|furniture
میز آرایش|dressing table|туалетный столик|furniture
جاکفشی|shoe cabinet|обувница|furniture
ویترین|display cabinet|витрина|furniture
نیمکت|bench|скамейка|furniture
پاف|ottoman|пуф|furniture
قفسه|shelf|полка|furniture
بار|bar counter|барная стойка|furniture
میز عسلی|coffee table|журнальный столик|furniture
صندلی اداری|office chair|офисный стул|furniture
تخت خواب بچه|crib|детская кроватка|furniture
آینه قدی|full-length mirror|зеркало в полный рост|furniture
جا رختی|coat rack|вешалка|furniture
توپ|ball|мяч|game
عروسک|doll|кукла|game
لگو|lego|лего|game
پازل|puzzle|пазл|game
ماشین اسباب‌بازی|toy car|игрушечная машина|game
خانه سازی|blocks|кубики|game
تاس|dice|кубик|game
کارت بازی|playing cards|игральные карты|game
منچ|ludo|ходилки|game
دومینو|domino|домино|game
یویو|yo-yo|йо-йо|game
بادبادک|kite|воздушный змей|game
توپ بسکتبال|basketball|баскетбольный мяч|game
راکت تنیس|tennis racket|теннисная ракетка|game
دوچرخه بچگانه|kids bike|детский велосипед|game
اسکوتر بچگانه|kids scooter|детский самокات|game
طناب بازی|jump rope|скакалка|game
فلش کارت|flashcard|карточка|game
چوب|wood|дерево|material
سنگ|stone|камень|material
شیشه|glass material|стекло|material
فلز|metal|металл|material
پلاستیک|plastic|пластик|material
پارچه|fabric|ткань|material
چرم|leather|кожа|material
کاغذ|paper|бумага|material
سرامیک|ceramic material|керамика|material
پنبه|cotton|хлопок|material
ابریشم|silk|шёлк|material
پشم|wool|шерсть|material
شادی|happiness|счастье|emotion
غم|sadness|грусть|emotion
خشم|anger|злость|emotion
ترس|fear|страх|emotion
شگفتی|surprise|удивление|emotion
انزجار|disgust|отвращение|emotion
اعتماد به نفس|confidence|уверенность|emotion
دلتنگی|longing|тоска|emotion
آرامش|calm|спокойствие|emotion
هیجان|excitement|волнение|emotion
خجالت|shyness|застенчивость|emotion
غرور|pride|гордость|emotion
ابری|cloudy|облачно|weather
آفتابی|sunny|солнечно|weather
بارانی|rainy|дождливо|weather
برفی|snowy|снежно|weather
مه‌آلود|foggy|туманно|weather
طوفانی|stormy|бурно|weather
بادی|windy|ветрено|weather
گرم|hot|жарко|weather
سرد|cold|холодно|weather
مرطوب|humid|влажно|weather
گاو|cow|корова|farm
اسب|horse|лошадь|farm
مرغ|hen|курица|farm
گوسفند|sheep|овца|farm
بز|goat|коза|farm
خوک|pig|свинья|farm
اردک|duck|утка|farm
شتر|camel|верблюд|farm
الاغ|donkey|осёл|farm
بوقلمون|turkey bird|индейка|farm
چمدان|suitcase|чемодан|travel
گذرنامه|passport|паспорт|travel
بلیت|ticket|билет|travel
هتل|hotel|отель|travel
فرودگاه|airport|аэропорт|travel
ایستگاه قطار|train station|вокзал|travel
نقشه|map|карта|travel
دوربین عکاسی|photo camera|фотоаппарат|travel
کوله‌پشتی سفری|travel backpack|походный рюкзак|travel
چتر نقشه|map case|чехол для карт|travel
راهنمای سفر|travel guide|путеводитель|travel
سوغاتی|souvenir|сувенир|travel
کمدی|comedy|комедия|genre
درام|drama|драма|genre
عاشقانه|romance|мелодрама|genre
ترسناک|horror|ужасы|genre
علمی‌تخیلی|science fiction|фантастика|genre
ماجراجویانه|adventure|приключения|genre
مستند|documentary genre|документальный|genre
انیمیشن|animation genre|мультфильм|genre
معمایی|mystery|детектив|genre
تاریخی|historical|исторический|genre
فانتزی|fantasy|фэнтези|genre
جنگی|war film|военный фильм|genre
انگلیسی|English|английский|language
فارسی|Persian|персидский|language
روسی|Russian|русский|language
عربی|Arabic|арабский|language
ترکی|Turkish|турецкий|language
فرانسوی|French|французский|language
آلمانی|German|немецкий|language
اسپانیایی|Spanish|испанский|language
ایتالیایی|Italian|итальянский|language
ژاپنی|Japanese|японский|language
چینی|Chinese|китайский|language
کره‌ای|Korean|корейский|language
دست|hand|рука|body
پا|foot|нога|body
چشم|eye|глаз|body
گوش|ear|ухо|body
بینی|nose|нос|body
دهان|mouth|рот|body
قلب|heart|сердце|body
مو|hair|волосы|body
انگشت|finger|палець|body
شانه|shoulder|плечо|body
زبان|tongue|язык|body
پشت|back|спина|body
صبحانه انگلیسی|English breakfast|английский завтрак|dish
لازانیا|lasagna|лазанья|dish
سوشی رول|sushi roll|суши-ролл|dish
نودل|noodles|лапша|dish
تاکو|taco|тако|dish
کیمچی|kimchi|кимчи|dish
پنیر|cheese|сыр|dish
ماست|yogurt|йогурт|dish
کره|butter|масло|dish
تخم‌مرغ|egg|яйцо|dish
ژامبون|ham|ветчина|dish
سوسیس|sausage|колбаса|dish
کنسرو|canned food|консервы|dish
سس گوجه‌فرنگی|tomato sauce|томатный соус|dish
سرکه|vinegar|уксус|dish
روغن زیتون|olive oil|оливковое масло|dish
سس مایونز|mayonnaise|майонез|dish
خیارشور|pickles|солёные огурцы|dish
زیتون پرورده|stuffed olives|фаршированные оливки|dish
کره بادام‌زمینی|peanut butter|арахисовая паста|dish
مربای گل سرخ|rose jam|варенье из роз|dish
آجیل|nuts mix|ореховая смесь|dish
پسته|pistachio nut|фисташка|dish
بادام‌زمینی|peanut|арахис|dish
فندق|hazelnut nut|лесной орех|dish
تخم آفتابگردان|sunflower seeds|семечки|dish
تخم کدو|pumpkin seeds|тыквенные семечки|dish
لواشک|fruit leather|фруктовая пастила|dish
آلوچه|green plum|зелёная слива|dish
زغال‌اخته|cornelian cherry|кизил|dish
به‌لیمو|lemon verbena|вербена|spice
رازیانه|fennel|фенхель|spice
جعفری خشک|dried parsley|сушёная петрушка|spice
پودر سیر|garlic powder|чесночный порошок|spice
پودر پیاز|onion powder|луковый порошок|spice
زیره سبز|green cumin|зелёная зира|spice
دارچین آسیاب‌شده|ground cinnamon|молотая корица|spice
وانیل|vanilla|ваниль|spice
جوز هندی|nutmeg|мускатный орех|spice
""")


WORDS_EXTRA = parse_words(r"""
موش صحرایی|gerbil|песчанка|animal
سگ وحشی|dingo|динго|animal
گربه وحشی|wildcat|лесной кот|animal
لاک‌پشت خشکی|tortoise|сухопутная черепаха|animal
خفاش|bat|летучая мышь|animal
آرمادیلو|armadillo|броненосец|animal
کفتار|hyena|гиена|animal
گراز وحشی|wild boar|дикий кабан|animal
قوی سیاه|black swan|чёрный лебедь|bird
مرغ عشق|lovebird|неразлучник|bird
کبوتر وحشی|rock dove|сизый голубь|bird
درنا|crane|журавль|bird
باکلان|cormorant|баклан|bird
توکای باغی|song thrush|певчий дрозд|bird
ترنج|bergamot|бергамот|fruit
نارنج|sour orange|померанец|fruit
گواوا|guava|гуаява|fruit
پاپایا|papaya|папайя|fruit
آلو قرمز|red plum|красная слива|fruit
سیب سبز|green apple|зелёное яблоко|fruit
لیموشیرین|sweet lemon|сладкий лимون|fruit
انبه رسیده|ripe mango|спелое манго|fruit
سیب‌زمینی شیرین|sweet potato|батат|vegetable
لوبیا سبز|green beans|стручковая фасоль|vegetable
کدو حلوایی|pumpkin|тыква|vegetable
پیازچه|spring onion|зелёный лук|vegetable
کاهو پیچ|iceberg lettuce|айсберг|vegetable
موسیر|shallot|шалот|vegetable
املت اسفناج|spinach omelette|омлет со шпинатом|dish
پلو مکزیکی|Mexican rice|мексиканский рис|dish
کتلت سیب‌زمینی|potato cutlet|картофельная котлета|dish
سوپ جو|barley soup|ячменный суп|dish
خوراک مرغ|chicken stew|куриное рагу|dish
کوکو سبزی|herb kuku|зелёный куку|dish
دمپخت|lentil stew|чечевичное рагу|dish
باقالی‌پلو|broad bean rice|рис с бобами|dish
کباب کوبیده|minced kebab|кебаб из фарша|dish
سوپ قارچ|mushroom soup|грибной суп|dish
نان پیتا|pita bread|пита|dish
برنج زعفرانی|saffron rice|сафрановый рис|dish
خورش کرفس|celery stew|сельдереевое рагу|dish
املت قارچ|mushroom omelette|грибной омлет|dish
سالاد الویه|Olivier salad|салат Оливье|dish
باقالی|fava beans|бобы|dish
لبو|boiled beet|варёная свёкла|dish
شیرینی نخودچی|chickpea cookie|нутовое печенье|dessert
کیک هویج|carrot cake|морковный торт|dessert
بستنی زعفرانی|saffron ice cream|шафрановое мороженое|dessert
حلوا|halwa|халва|dessert
فرنی|milk pudding|молочный десерт|dessert
مسقطی|muscat candy|мускатная халва|dessert
قهوه یخی|iced coffee|айс-кофе|drink
آب هندوانه|watermelon juice|арбузный сок|drink
شربت آلبالو|sour cherry drink|вишнёвый напиток|drink
شیرموز|banana milkshake|банановый коктейль|drink
آب گازدار|sparkling water|газированная вода|drink
پودر کاری|curry powder|карри|spice
زعفران دم‌کرده|saffron brew|настой шафрана|spice
ترخون خشک|dried tarragon|сушёный тархун|spice
فلفل سفید|white pepper|белый перец|spice
ترکمنستان|Turkmenistan|Туркменистан|country
ازبکستان|Uzbekistan|Узбекистан|country
گرجستان|Georgia|Грузия|country
ارمنستان|Armenia|Армения|country
جمهوری آذربایجان|Azerbaijan|Азербайджان|country
پاکستان|Pakistan|Пакистان|country
باغ فین|Fin Garden|сад Фин|landmark
سی‌وسه‌پل|Si-o-se-pol bridge|мост Си-о-се-Пол|landmark
برج آزادی|Azadi Tower|башня Азади|landmark
پل خواجو|Khaju Bridge|мост Хаджу|landmark
کارگردان|film director|режиссёр|job
تدوین‌گر|film editor|монтажёр|job
مربی مهدکودک|kindergarten teacher|воспитатель|job
شهردار|mayor|мэр|job
سیاست‌مدار|politician|политик|job
دامدار|livestock farmer|животновод|job
روان‌درمانگر|psychotherapist|психотерапевт|job
گفتاردرمانگر|speech therapist|логопед|job
بینایی‌سنج|optometrist|окулист|job
ماما|midwife|акушерка|job
کاردرمانگر|occupational therapist|эрготерапевт|job
بهیار|nursing assistant|санитар|job
پدل|padel|падел|sport
تری‌اتلون|triathlon|триатлон|sport
پرتاب نیزه|javelin throw|метание копья|sport
اسکیت روی یخ|figure skating|фигурное катание|sport
نی|ney flute|ней|instrument
قانون|qanun instrument|канун|instrument
بالابان|balaban instrument|балабан|instrument
گارمون|garmon accordion|гармонь|instrument
آباژور|floor lamp|торшер|home
شومینه|fireplace|камин|home
پرده کرکره|blinds|жалюзи|home
تشک یوگا|yoga mat|коврик для йоги|home
جاکلیدی|key holder|держатель ключей|home
سینی|tray|поднос|home
قندان|sugar bowl|сахарница|home
جاروی دستی|hand brush|ручная щётка|home
دوربین ورزشی|action camera|экшн-камера|electronic
پلوپز|rice cooker|мультиварка|electronic
چاپگر سه‌بعدی|3D printer|3D-принтер|electronic
عینک واقعیت مجازی|VR headset|VR-очки|electronic
کیس کامپیوتر|computer case|системный блок|electronic
آتشفشان خاموش|extinct volcano|потухший вулкан|nature
جزیره مرجانی|coral island|коралловый остров|nature
دلتای رود|river delta|дельта реки|nature
جنگل بارانی|rainforest|тропический лес|nature
دشت لاله|tulip field|поле тюльпанов|nature
موج دریا|sea wave|морская волна|nature
رودخانه یخ‌زده|frozen river|замёрзшая река|nature
شبنم صبحگاهی|morning dew|утренняя роса|weather
باد پاییزی|autumn wind|осенний ветер|weather
شقایق|poppy|мак|flower
گل نرگس زرد|yellow daffodil|жёлтый нарцисس|flower
بنفشه وحشی|wild violet|лесная фиалка|flower
گل ساعتی|passion flower|пассифлора|flower
زیتون|olive tree|олива|tree
انار|pomegranate tree|гранатовое дерево|tree
کاج نوئل|spruce|ель|tree
ارغوان|Judas tree|багряник|tree
نقاشی روی سفال|painting on pottery|роспись керамики|hobby
کویلینگ|quilling|квиллинг|hobby
باتیک|batik|батик|hobby
عکاسی ماکرو|macro photography|макросъёмка|hobby
باغبانی آپارتمانی|indoor gardening|комнатное садоводство|hobby
قصه‌گویی|storytelling|рассказывание историй|hobby
گلدوزی هنری|art embroidery|художественная вышивка|art
ویترای|stained glass|витраж|art
هنر کاشی‌کاری|tilework|изразцовое искусство|art
مینیاتور|miniature painting|миниатюра|art
آچار فرانسه|adjustable wrench|разводной ключ|tool
انبر|tongs|щипцы|tool
اره مویی|jigsaw|лобзик|tool
پیچ‌گوشتی برقی|electric screwdriver|шуруповёрт|tool
توپ فوتبال|football ball|футбольный мяч|game
عروسک پارچه‌ای|rag doll|тряпичная кукла|game
ماشین کنترلی|remote control car|машинка на пульте|game
لگوی شهر|city lego|лего-город|game
ماه‌نشین|moon lander|лунный модуль|space
تلسکوپ|telescope|телескоп|space
سیاه‌چاله|black hole|чёрная дыра|space
شیشه مات|frosted glass|матовое стекло|material
چوب بامبو|bamboo|бамбук|material
امید|hope|надежда|emotion
حسادت|jealousy|ревность|emotion
چادر مسافرتی|tent|палатка|travel
قمقمه|water bottle|фляга|travel
کیف کمری|waist bag|поясная сумка|travel
""")

ALL_WORDS = WORDS + WORDS_EXTRA
