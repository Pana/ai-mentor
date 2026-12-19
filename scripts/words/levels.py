"""Puts the words in teaching order, easy to hard, and writes `level` into server/src/words-curriculum.json.

    python3 scripts/words/levels.py

Levels (docs/words-plan.md, "学习顺序"):
  1 启蒙: things a child sees and says every day, short words: greetings, 1-10, colours, body, family, pets and farm
          animals, fruit, school bag things, toys; yes/no, I/you/my.
  2 日常: more everyday things (food, clothes, home, transport, nature), 11-20, the first verbs and adjectives one can
          act out (run, jump, big, small, happy), in/on/under, he/she/it, a/the/and/can.
  3 进阶: places, jobs, time and weekdays, weather and seasons, school subjects, most verbs and adjectives, the rest of
          the pronouns and positions, tens and ordinals.
  4 提高: abstract and long words, months, function words that only make sense in a sentence (because, should, ago).
Inside a level: by theme in the order below (so a day's words hang together), then shorter words first.
Edit the lists here, run the script, commit both.
"""
import json, re
from pathlib import Path

PATH = Path(__file__).resolve().parents[2] / 'server/src/words-curriculum.json'

LEVELS = {
    1: """hello hi goodbye thank sorry OK yes no
          one two three four five six seven eight nine ten
          red blue green yellow black white pink brown
          eye ear nose mouth face hand head arm leg foot
          mother father baby boy girl sister brother family
          cat dog pig duck bird fish cow bee bear panda monkey rabbit
          apple banana egg cake milk rice orange
          book pen bag pencil ruler ball doll kite toy bed cup door box sun moon star tree
          I you my""",
    2: """please welcome fine plant
          eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty
          colour hair body
          grandfather grandmother friend man woman child kid teacher student uncle aunt
          tiger lion elephant horse sheep chicken mouse animal tail pet
          bread noodle juice water tea candy grape tomato potato fruit food meat soup vegetable ice_cream
          cap coat dress shirt shoe sock skirt shorts sweater trousers clothes
          desk chair school classroom blackboard schoolbag paper map
          house home room window table clock TV phone light wall floor fan glass computer
          robot football basketball ping-pong piano gift
          bus car bike boat plane ship train taxi
          flower grass rain snow fire sea river hill lake ice sunny cloudy windy
          park zoo shop
          run jump swim fly sing dance eat drink look see read write draw sit stand open close sleep walk play like
          big small long short tall hot cold happy sad good new old fast slow
          in on under up down
          he she it we they this that your his her a the and can""",
    3: """beach cinema city farm garden hospital library street supermarket China world
          doctor nurse driver farmer police worker astronaut job work
          spring summer autumn winter weather warm cool season
          morning afternoon evening night day week today tomorrow yesterday time o'clock year month hour minute now early late
          Monday Tuesday Wednesday Thursday Friday Saturday Sunday
          hurt ill healthy breakfast lunch dinner
          cousin parent people name age Mr Mrs Miss Ms
          birthday party game song story film holiday sport
          class lesson English Chinese maths art music PE science letter word question playground learn study
          kitchen toilet umbrella photo picture card candle money
          go come get give take put make cook wash help find buy sell call catch cut cry listen talk tell say speak ask
          answer meet stop turn try use want wait wake wear watch win live move bring have do be
          beautiful clean dirty cute nice great bad easy heavy thin strong young little quiet lovely
          angry hungry tired busy kind clever excited love
          behind beside between near front middle back out over top here there far left right
          me him us them our their its these those
          what who where how not to with at for from of very too some many much all also again
          thirty forty fifty sixty seventy eighty ninety hundred
          first second third fourth fifth sixth seventh eighth ninth tenth""",
}

# Theme order inside a level: what a beginner needs first.
THEME_ORDER = ['问候与礼貌', '数字', '颜色', '身体与健康', '家人与人物', '动物', '食物与饮料', '衣物', '学校与学习',
               '玩具、运动与活动', '家居与物品', '交通', '自然', '天气与季节', '地点', '职业', '时间', '月份与星期',
               '方位', '动作', '描述', '情绪与状态', '代词', '功能词']
# Numbers, weekdays and months keep their own order (one, two, three …), not shortest first.
SEQUENCED = {'数字', '月份与星期'}


def syllables(word, examples):
    return examples.get(word, {}).get('syllables', word).count('·') + 1


def main():
    words = json.loads(PATH.read_text())
    examples = json.loads((PATH.parent / 'words-examples.json').read_text())
    level_of = {}
    for level, text in LEVELS.items():
        for token in text.split():
            word = token.replace('_', ' ')
            assert word not in level_of, f'{word} is in two levels'
            level_of[word] = level
    known = {w['word'] for w in words}
    unknown = set(level_of) - known
    assert not unknown, f'not in the library: {sorted(unknown)}'
    for i, w in enumerate(words):
        w['level'] = level_of.get(w['word'], 4)
        w['_i'] = i
    sequenced_index = {}
    for w in words:
        if w['theme'] in SEQUENCED:
            sequenced_index[w['word']] = len(sequenced_index)
    def key(w):
        inside = (sequenced_index[w['word']],) if w['theme'] in SEQUENCED else (syllables(w['word'], examples), len(w['word']), w['word'].lower())
        return (w['level'], THEME_ORDER.index(w['theme']), *inside)
    words.sort(key=key)
    for w in words:
        del w['_i']
    PATH.write_text('[\n' + ',\n'.join('  ' + json.dumps(w, ensure_ascii=False) for w in words) + '\n]\n')
    for level in range(1, 5):
        row = [w['word'] for w in words if w['level'] == level]
        print(f'第 {level} 级 {len(row)} 个：' + ' '.join(row))


main()
