# -*- coding: utf-8 -*-
"""Shared multilingual slot lexicon for the content-bank generator.

Every line is "fa|en|ru".  Topics are conversation subjects that read
naturally inside the question frames in ``frames.py``.  Nothing here is
generated or machine-duplicated: each triple is a distinct concept.

APPEND ONLY — generator output indexes are validated for uniqueness, and
tests count the composed entries per bank.
"""


def parse(block: str) -> list[tuple[str, str, str]]:
    out = []
    for line in block.strip().splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        fa, en, ru = (p.strip() for p in line.split("|"))
        out.append((fa, en, ru))
    return out


# ---------------------------------------------------------------- topics ----
# Conversation topics (compat / ask-question / common-ground / truth prompts).
TOPICS = parse(r"""
موسیقی|music|музыка
فیلم و سریال|movies and series|фильмы и сериалы
کتاب خواندن|reading books|чтение книг
سفر کردن|traveling|путешествия
طبیعت|nature|природа
ورزش|sports|спорт
آشپزی|cooking|готовка
قهوه|coffee|кофе
چای|tea|чай
خواب|sleep|сон
رویا دیدن|dreaming|мечты
حیوانات خانگی|pets|домашние животные
سگ‌ها|dogs|собаки
گربه‌ها|cats|кошки
دریا|the sea|море
کوه‌ها|mountains|горы
جنگل|the forest|лес
باران|rain|дождی
برف|snow|снег
آسمان شب|the night sky|ночное небо
ستاره‌ها|stars|звёзды
ماه|the moon|луна
خورشید|the sun|солнце
فصل بهار|spring|весна
فصل تابستان|summer|лето
فصل پاییز|autumn|осень
فصل زمستان|winter|зимا
شهر|the city|город
روستا|village life|жизнь в деревне
خانه|home|дом
خانواده|family|семья
دوستی|friendship|дружба
عشق|love|любовь
اعتماد|trust|доверие
صداقت|honesty|честность
خنده|laughter|смех
شوخ‌طبعی|humor|юмор
هنر|art|искусство
نقاشی|painting|рисование
عکاسی|photography|фотография
رقص|dance|танцы
تئاتر|theatre|театر
شعر|poetry|поэзия
ادبیات|literature|литература
تاریخ|history|история
علم|science|наука
فناوری|technology|технологии
هوش مصنوعی|artificial intelligence|искусственный интеллект
بازی‌های ویدیویی|video games|видеоигры
بازی‌های فکری|board games|настольные игры
ورزش فوتبال|football|футбол
ورزش بسکتبال|basketball|баскетбол
شنا|swimming|плавание
دویدن|running|бег
یوگا|yoga|йогا
مدیتیشن|meditation|медитация
سبک زندگی سالم|a healthy lifestyle|здоровый образ жизни
خوراکی‌های سالم|healthy food|здоровая еда
فست‌فود|fast food|фастфود
شیرینی‌ها|sweets|сладости
پختن نان|baking bread|выпечка хлебا
کافه‌ها|cafés|кофейни
رستوران‌ها|restaurants|ресторан‌ها
غذاهای ایرانی|Persian food|персидская кухня
غذاهای دریایی|seafood|морепродукты
گیاه‌خواری|vegetarianism|вегетарианство
خواب‌های رنگی|colourful dreams|цветные сны
کار و حرفه|work and career|работа و карьера
تحصیل|studying|учёба
یادگیری زبان|learning languages|изучение языков
زبان انگلیسی|the English language|английский язык
زبان روسی|the Russian language|русский язык
نوشتن|writing|написание текстов
وبلاگ‌نویسی|blogging|блогинг
شبکه‌های اجتماعی|social networks|соцсетی
اینترنت|the internet|интернет
گوشی موبایل|mobile phones|мобильные телефоны
کامپیوتر|computers|компьютеры
ماشین‌ها|cars|автомобили
دوچرخه|bicycles|велосипедها
پرواز|flying|полёты
قطار|trains|поезда
دریانوردی|sailing|плавание под парусом
کوهنوردی|hiking|походы
کمپ زدن|camping|кемпинг
بازارگردی|market hopping|походы по рынкам
مد و لباس|fashion|мода
عطر|perfume|парфюмерی
زیورآلات|jewelry|украшения
رنگ‌ها|colours|цвета
نقش و نگار|patterns and design|узоры и дизайн
معماری|architecture|архитектура
باغبانی|gardening|садоводство
گل‌ها|flowers|цветы
درخت‌ها|trees|деревья
پرندگان|birds|птицы
حیوانات وحشی|wild animals|дикие животные
اقیانوس|the ocean|океان
جزیره‌ها|islands|острова
بیابان|the desert|пустыня
آتشفشان|volcanoes|вулканы
هوا و آب‌وهوا|the weather|погода
رعد و برق|thunderstorms|грозы
رنگین‌کمان|rainbows|радугا
گرمایش زمین|climate change|изменение клиما
محیط زیست|the environment|окружающая средا
فضا|outer space|космос
سیاره‌ها|planets|планетه‌ها
ماه و مریخ|the Moon and Mars|Луна и Марс
اختراعات|inventions|изобретات
کشف‌های علمی|scientific discoveries|научные открытия
فلسفه|philosophy|философیя
روانشناسی|psychology|психология
انگیزه|motivation|мотивация
موفقیت|success|успех
شکست|failure|неудача
هدف گذاشتن|setting goals|постановка целей
پس‌انداز|saving money|экономия денег
خرید کردن|shopping|походы по магазинам
هدیه دادن|giving gifts|дарить подарки
جشن‌ها|celebrations|празднествا
نوروز|Nowruz|Новруз
شب یلدا|Yalda night|Ночь Йальда
جشن تولد|birthdays|дни рождения
عیدها|holidays|праздники
مهمانی‌ها|parties|вечеринки
دورهمی‌های دوستانه|hangouts with friends|встречи с друзьями
تنهایی|solitude|уединение
شلوغی|crowds|толпа
سکوت|silence|тишина
سر و صدا|noise|шум
موزیک زنده|live music|живая музыка
کنسرت‌ها|concerts|концерты
فستیوال‌ها|festivals|фестивали
موزه‌ها|museums|музеи
کتابخانه‌ها|libraries|библиотеки
پارک‌ها|parks|парки
کافه‌گردی|café hopping|кафе-туризм
پیاده‌روی|walking|прогулки
شهرگردی|city exploring|прогулки по городу
روستاگردی|countryside trips|поездки за город
دریاچه‌ها|lakes|озёра
رودخانه‌ها|rivers|реки
آبشارها|waterfalls|водопады
غارها|caves|пещеры
حیوانات خانگی عجیب|exotic pets|экзотические питомцы
آکواریوم|aquariums|аквариумы
باغ وحش|zoos|зоопарки
دویدن در پارک|running in the park|бег в парке
باشگاه|the gym|тренажёрный зал
کوه و دره|mountains and valleys|горы и долины
جاده و سفر جاده‌ای|road trips|автопутешествия
چمدان بستن|packing a suitcase|сборы чемодана
هتل‌ها|hotels|отели
خانه درختی|treehouses|дом на дереве
کاروان|caravans|караваны
ماهیگیری|fishing|рыбалка
عکاسی از طبیعت|nature photography|фотография природы
ستاره‌شناسی|stargazing|астрономия
شمع و نور|candlelight|свечи
عطر چوب|the smell of wood|запах дерева
کتاب‌فروشی‌ها|bookshops|книжные магазین‌ها
دست‌سازه‌ها|handmade crafts|ручные поделки
سرامیک|pottery|керамика
خطاطی|calligraphy|каллиграфия
سینمای کلاسیک|classic cinema|классическое кино
مستند|documentaries|документальные фильмы
انیمیشن|animation|анимация
بازیگری|acting|актёрское мастерство
مدیریت زمان|time management|тайм-менеджмент
عادت‌های روزانه|daily habits|ежедневные привычки
صبح زود|early mornings|раннее утро
شب‌بیداری|late nights|поздние ночи
خواب نیم‌روزی|naps|дневной сон
صبحانه|breakfast|завтрак
ناهار|lunch|обед
شام|dinner|ужین
آشپزی با دوستان|cooking with friends|готовка с друзьями
پیک‌نیک|picnics|пикники
کباب|kebab|кебаб
پیتزا|pizza|пицца
سوشی|sushi|суши
بستنی|ice cream|мороженه
شکلات|chocolate|шоколاد
میوه‌های استوایی|tropical fruits|тропические фрукты
آب میوه|juices|соки
نوشیدنی‌های گرم|hot drinks|горячие напитки
چای دارچین|cinnamon tea|чай с корицей
قهوه لاته|lattes|латте
آشپزخانه|the kitchen|кухня
گل‌آرایی|flower arranging|флористика
لباس‌های رنگارنگ|colourful clothes|яркая одежدا
کفش‌های ورزشی|sneakers|кроссовки
استایل مینیمال|minimal style|минимализм
کادو پیچی|gift wrapping|украшение подарков
گردنبند|necklaces|ожерелья
ساعت مچی|wristwatches|наручные часы
کیف|bags|сумки
عینک|glasses|очки
آرایش|makeup|макияж
مراقبت از پوست|skincare|уход за кожей
آرامش|calmness|спокойствие
انرژی مثبت|positive energy|позитивная энергия
خودشناسی|self-discovery|самопознание
مهربانی|kindness|добротا
بخشش|forgiveness|прощение
صبر|patience|терпение
شجاعت|courage|смелость
خلاقیت|creativity|креативность
کنجکاوی|curiosity|любопытство
شادی|happiness|счастьه
غصه|sadness|грусть
هیجان|excitement|волнение
آرامش ذهن|peace of mind|душевное спокойствие
خاطره‌های بچگی|childhood memories|детские воспоминания
مدرسه|school|школа
دوست‌های قدیمی|old friends|старые друзья
اولین عشق|first love|первая любовь
روزهای دانشگاه|university days|студенческие годы
اولین کار|the first job|первая работа
اسباب‌بازی‌ها|toys|игрушки
کارتون‌های بچگی|childhood cartoons|детские мультфильмы
بازی‌های کودکانه|kids' games|детские игры
شنا کردن در دریا|swimming in the sea|плавание в море
آدم‌برفی|snowmen|снежная баба
چتربازی|skydiving|парашютный спорт
غواصی|diving|дайвинг
دوچرخه‌سواری|cycling|велоспорт
اسکی|skiing|горные лыжи
اسکیت|skating|коньки
صخره‌نوردی|rock climbing|скалолазание
یوگا در پارک|yoga in the park|йога в парке
پیاده‌روی طولانی|long walks|долгие прогулки
ساعت‌های خلوت|quiet hours|тихие часы
روزهای بارانی|rainy days|дождливые дни
پنجره و نور|windows and light|окна и свет
پتوی گرم|warm blankets|тёплые плед
گلدان روی میز|a plant on the desk|растение на столе
عکس‌های قدیمی|old photos|старые фотографии
نامه نوشتن|writing letters|написание писем
گفت‌وگوی عمیق|deep talks|глубокие разговоры
"""
)


# ----------------------------------------------------------- situations ----
# Scenario slots for cooperation / mood banks.
SITUATIONS = parse(r"""
برنامه‌ریزی یه سفر دونفره|planning a trip together|план совместной поездки
انتخاب یه فیلم برای تماشا|choosing a movie to watch|выбор фильма для просмотра
پختن یه شام مشترک|cooking a dinner together|совместный ужин
تمیز کردن یه اتاق شلوغ|tidying a messy room|уборка комнаты
باغبانی تو یه باغچهٔ کوچیک|gardening in a small plot|садоводство на грядке
گم شدن تو یه شهر ناشناخته|getting lost in a new city|потеряться в незнакомом городе
برنامه‌ریزی یه مهمونی|planning a party|организация вечеринки
انتخاب هدیه برای یه دوست|picking a gift for a friend|выбор подарка другу
رسیدن به یه قطار در حال حرکت|catching a departing train|успеть на поезд
گیر افتادن زیر بارون|being caught in the rain|попасть под дождь
راه‌اندازی یه کار کوچیک|starting a small project|запуск небольшого проекта
یادگیری یه مهارت تازه|learning a new skill|изучение нового навыка
انتخاب اسم برای یه حیوان خانگی|naming a pet|выбор имени для питомца
بازسازی یه اتاق قدیمی|renovating an old room|ремонт старой комнаты
سفر با قطار شبانه|taking an overnight train|ночная поездка
پیاده‌روی تو جنگل|walking through a forest|прогулка по лесу
کمپ زدن کنار دریاچه|camping by a lake|кемпинг у озера
جمع‌آوری کمک برای یه کار خیر|organising charity help|благотворительная акция
کتاب خوندن زیر نور شمع|reading by candlelight|чтение при свечах
تماشای غروب آفتاب|watching the sunset|наблюдение за закатом
ستاره‌شناسی تو یه شب صاف|stargazing on a clear night|звезды в ясную ночь
عکاسی از یه جشن قدیمی|photographing an old festival|съемка праздника
تماشای بارون از پنجره|watching rain from a window|дождь за окном
گم کردن چتر تو یه روز بارونی|losing an umbrella in the rain|потерять зонт под дождем
پیدا کردن یه کتاب قدیمی|finding an old book|найти старую книгу
گپ زدن تو یه کافهٔ دنج|chatting in a cozy café|разговор в уютном кафе
قایق‌سواری روی دریاچه|boating on a lake|лодка на озере
تماشای رنگین‌کمان|watching a rainbow|наблюдение за радугой
دویدن تو پارک صبحگاهی|morning jogging in the park|утренняя пробежка
پختن نان تازه|baking fresh bread|выпечка свежего хлеба
دیدن یه نمایش خیابانی|watching a street show|уличное представление
شروع یه روز با انرژی|starting a day full of energy|бодрое начало дня
تمام کردن یه پروژهٔ طولانی|finishing a long project|завершение долгого проектه
منتظر موندن تو یه فرودگاه|waiting at an airport|ожидание в аэропорту
آشپزی با دستور جدید|cooking from a new recipe|готовка по новому рецепту
دیدن یه دوست قدیمی|meeting an old friend|встреча со старым другом
تماشای اولین برف|watching the first snow|первый снег
راه رفتن تو برف|walking in the snow|прогулка по снегу
گوش دادن به صدای دریا|listening to the sea|шум моря
تماشای پرواز پرندگان|watching birds fly|полет птиц
ساختن یه کاردستی|making a handmade craft|сделать поделку
نقاشی کشیدن از طبیعت|painting a landscape|рисование природы
یه روز بدون گوشی|a day without a phone|день без телефона
خوندن یه نامهٔ قدیمی|reading an old letter|старое письмо
تماشای یه فیلم سیاه‌وسفید|watching a black-and-white film|чёрно-белое кино
رفتن به یه موزه|visiting a museum|поход в музей
گم شدن تو یه کتاب‌فروشی|getting lost in a bookshop|заблудиться в книжном
قهوه خوردن تو یه روز سرد|having coffee on a cold day|кофе в холодный день
دوچرخه‌سواری کنار رودخانه|cycling along a river|велопрогулка вдоль реки
تماشای ابرها|cloud watching|наблюдение за облаками
گل کاشتن تو گلدون|planting a flower pot|посадить цветок
ساختن یه آلبوم عکس|making a photo album|создать фотоальбوم
پیدا کردن یه مسیر جدید|finding a new route|найти новый маршрут
تماشای یه طلوع زودهنگام|watching an early sunrise|ранний рассвет
شنا تو دریای آفتابی|swimming in a sunny sea|плавание в море
پیک‌نیک تو باغ|a picnic in the garden|пикник в саду
بازی کردن تو یه روز بارانی|playing games on a rainy day|игры в дождливый день
کمک به یه غریبه|helping a stranger|помочь незнакомцу
تماشای یه نمایشگاه هنری|visiting an art show|выставка искусств
گپ زدن تا نیمه‌شب|talking until midnight|разговор до полуночи
گم کردن مسیر تو شهر|losing the way in the city|потеряться в городе
دیدن یه رنگین‌کمان دوقلو|seeing a double rainbow|двойная радуга
گوش دادن به یه پادکست|listening to a podcast|прослушать подкаست
تماشای قایق‌های ماهیگیری|watching fishing boats|рыбацкие лодки
راه‌اندازی یه باغچهٔ سبزی|starting a vegetable garden|огород на окне
تماشای اولین فصل یه سریال|watching a new series|новый сериал
دیر رسیدن به یه قرار|being late for a meeting|опоздать на встречу
پیدا کردن یه سکهٔ قدیمی|finding an old coin|найти старую монету
شروع یه عادت تازه|starting a new habit|новая привычка
تماشای یه جشنوارهٔ نور|watching a festival of lights|праздник огней
گپ زدن زیر نور ماه|talking under moonlight|разговор при луне
تماشای یه کنسرت خیابانی|watching a street concert|уличный концерт
دویدن زیر بارون|running in the rain|бег под дождем
ساختن یه کیک تولد|baking a birthday cake|торт на день рождения
دیدن یه آتشفشان از نزدیک|seeing a volcano up close|увидеть вулкан
گم شدن تو یه جنگل مه‌آلود|lost in a foggy forest|туманный лес
تماشای بازی بچه‌ها تو پارک|watching kids play in the park|дети в парке
گوش دادن به صدای زنگ کلیسا|hearing church bells|колокола
رفتن به یه بازار سنتی|visiting a traditional market|традиционный рынок
تماشای ماه کامل|watching a full moon|полнолуние
شروع یه سفر غیرمنتظره|an unexpected trip|незапланированная поездка
گم کردن چمدان تو فرودگاه|losing a suitcase at the airport|потерять чемодан
تماشای یه روز آفتابی پس از بارون|a sunny day after rain|солнце после дождя
"""
)


# ----------------------------------------------------------- activities ----
# Short activity/topic slots for dare / common-ground frames.
ACTIVITIES = parse(r"""
موزیک|music|музыка
فیلم دیدن|watching movies|просмотр фильмов
کتاب خوندن|reading|чтение
آشپزی|cooking|готовка
نقاشی|painting|рисование
عکاسی|photography|фотография
رقص|dance|танцы
ورزش|sports|спорт
شنا|swimming|плавание
دویدن|running|бег
دوچرخه‌سواری|cycling|велоспорт
کوهنوردی|hiking|походы
کمپ|camping|кемпинг
سفر|travel|путешествия
بازی‌های فکری|board games|настольные игры
بازی ویدیویی|video games|видеоигры
یادگیری زبان|language learning|изучение языков
نوشتن|writing|написание
باغبانی|gardening|садоводство
آواز خوندن|singing|пение
ساز زدن|playing instruments|игра на инструментах
تئاتر|theatre|театر
کافه‌گردی|café hopping|кафе
آشپزی با دوستان|cooking together|готовка вместе
پیک‌نیک|picnics|пикники
عکاسی از طبیعت|nature photography|фото природы
ستاره‌شناسی|stargazing|астрономیя
ماهیگیری|fishing|рыбалка
گل‌آرایی|flower arranging|флористика
کاردستی|handicrafts|поделки
سرامیک|pottery|керамика
خطاطی|calligraphy|каллиграфия
مد و استایل|fashion|мода
کتاب‌فروشی گردی|bookshop browsing|книжные магазины
فیلمبرداری|filming|съёмка видео
ویلا و طبیعت|countryside trips|загородные поездки
بازارگردی|market hopping|походы по рынкам
هدیه دادن|gift giving|подарки
جشن تولد|birthdays|дни рождения
مهمونی|parties|вечеринки
گفت‌وگوی عمیق|deep talks|глубокие разговоры
خواب نیم‌روزی|naps|дневной сون
صبح زود بیدار شدن|waking up early|ранний подъём
"""
)
