"""OCR 结果的后处理：修正识别模型常见的系统性错误。

这里只放有把握的规则。宁可漏修，也不要把正确的词改错。
"""

import re

# 识别模型常把小假名认成大假名：ちゃん → ちやん，でしょ → でしよ。
# 只处理“几乎不可能是大假名”的组合。
#   き・ぎ・し・じ・ち・ぢ + や：几乎总是拗音（きゃ しゃ じゃ ちゃ …）
#   例外：ちやほや（把人宠坏）里的“や”是真的大假名，所以后面是“ほ”时不改
#   ひ・み・に・り + や 不处理：ひやかし、みやげ、にやにや 都是真词
_SMALL_YA_RE = re.compile(r"([きぎしじちぢ])や(?!ほ)")

_FIXED = [
    ("でしよ", "でしょ"),
    ("ちよつと", "ちょっと"),
    ("ちよっと", "ちょっと"),
]


def fix_ja(text: str) -> str:
    text = text.strip()
    text = _SMALL_YA_RE.sub(lambda m: m.group(1) + "ゃ", text)
    for wrong, right in _FIXED:
        text = text.replace(wrong, right)
    return text


def fix_zh(text: str) -> str:
    return text.strip()


# ---------------------------------------------------------------- 语言校验
#
# 有些画面（比如片头片尾曲）里中日两行的位置和正片相反，识别出来的就是“用日文模型读中文”的乱码。
# 按文字脚本做一个粗筛：日文轨里不该出现“没有假名、却有简体中文专用字”的句子，反之亦然。

_KANA_RE = re.compile(r"[぀-ゟ゠-ヿ]")
_HAN_RE = re.compile(r"[㐀-䶿一-鿿]")

# 常用的简体中文专用字（日语汉字里不用这些字形）。只用来判断“这句话是不是中文”，不求完整。
_SIMPLIFIED_ONLY = set(
    "这们说对时为么进动过还发开关门问间样个吗吧呢啊你您她没种东车长见话请听买卖书读乐气经让谁爱亲"
    "头边总应妈爸别带红难题图岁热线认识该觉课节错场设计译试达远运连选办记许论"
)


def has_script(text: str) -> bool:
    """文本里有没有假名或汉字（过滤掉纯数字、纯符号的噪声）。"""
    return bool(_KANA_RE.search(text) or _HAN_RE.search(text))


# 只由横线、竖线笔画组成的“文字”（三三三三、一一）几乎都是画面里的线条被误认
_STROKES_ONLY_RE = re.compile(r"[一二三十丨|ーｰ\-—－_\s]+")


def is_noise(text: str) -> bool:
    """明显不是字幕的内容：画面水印（含 @）、只有笔画线条。"""
    return "@" in text or "＠" in text or bool(_STROKES_ONLY_RE.fullmatch(text))


def looks_garbled(text: str) -> bool:
    """倒置的文字常读成大量零碎数字、单个字母和符号，夹着少数汉字。"""
    if len(text) < 9 or not re.search(r"\d", text):
        return False
    # 价格、日期、编号和英文单词通常成组出现，不按单个数字或字母计数。
    fragments = re.findall(r"\d+(?:[.,:/-]\d+)*|[A-Za-z]+|[¥￥$#<>\\]", text)
    digits = sum(part[0].isdigit() for part in fragments)
    stray = sum(len(part) == 1 and not part.isdigit() for part in fragments)
    script = len(_KANA_RE.findall(text)) + len(_HAN_RE.findall(text))
    return digits >= 4 and digits + stray >= script and (
        stray >= 3 or (digits >= 6 and bool(re.search(r"[¥￥$#<>\\](?!\d)", text)))
    )


def usable_text(text: str, lang: str) -> bool:
    if not has_script(text) or is_noise(text) or looks_garbled(text):
        return False
    return not (looks_chinese(text) if lang == "ja" else looks_japanese(text))


def looks_chinese(text: str) -> bool:
    """没有假名，并且含简体中文专用字。"""
    return not _KANA_RE.search(text) and any(c in _SIMPLIFIED_ONLY for c in text)


def looks_japanese(text: str) -> bool:
    """假名占比较高，更像日文而不是中文里夹了个别假名（人名等）。"""
    kana = len(_KANA_RE.findall(text))
    han = len(_HAN_RE.findall(text))
    return kana >= 3 and kana / max(kana + han, 1) > 0.3
