# 背单词配图：提示词

给生成图片的 Agent 用。第一批是第 1、2 级里画得出来的 233 个词（2026-12-16 已生成），第二批是第 3、4 级的 215 个。画不出来的功能词、代词，以及能直接显示数字的 11～20、整十数（thirty～hundred）、序数词（first～tenth）不配图。设计背景见 [words-plan.md](words-plan.md) 第 5 节，难易分级见同文件“学习顺序”。

## 交付要求

- **一词一图**，正方形。生成 1024×1024，交付时导出 **512×512 WebP**，每张最好不超过 60 KB。
- **背景透明**（PNG 转 WebP 保留透明）；做不到透明就用纯白 `#FFFFFF`，不要有底纹、边框、阴影地面。
- **文件名** = 下面表里“文件”一列，全小写，空格换成 `-`，例如 `ice-cream.webp`、`ping-pong.webp`、`i.webp`、`tv.webp`。
- 全部放在一个文件夹 `words-art/` 里交回来，再上传到 OSS（和古诗插图一样不进 git）。页面会先用图片，没有图片的词还用 emoji。
- **图里绝对不能有任何文字、字母或数字**（招牌、书页、黑板、衣服上都不行）：孩子要从图认词，图里出现单词就等于泄题，而且模型写的字母常常是错的。

## 统一画风（每张图的提示词都以这段开头）

```
Children's picture-book illustration for a vocabulary flashcard, for Chinese children aged 6–9.
Flat vector style with soft rounded shapes, clean thick outlines, gentle shading, warm friendly colours.
One clear subject, centred, filling about 70% of the square, nothing else competing for attention.
Plain transparent background (or pure white), no ground shadow, no frame.
Absolutely no text, letters, numbers or symbols anywhere in the image.
Characters are cute and friendly, East Asian Chinese children and adults, simple happy faces.
```

然后接一行 `Subject: ` 加上表里“画什么”那一列。

## 反复出现的人物

同一批图里人物要长得一样，先生成这几个角色的设定图，后面每张图都参照它们：

| 叫法 | 样子 |
|---|---|
| the boy | 7 岁中国男孩，黑色短发，黄色 T 恤，蓝色短裤，白色运动鞋 |
| the girl | 7 岁中国女孩，黑色双马尾，浅粉色上衣，蓝色裙子 |
| the mother | 30 多岁，齐肩黑发，绿色上衣 |
| the father | 30 多岁，黑色短发，圆框眼镜，蓝色衬衫 |
| the grandmother | 白发挽成发髻，紫色开衫 |
| the grandfather | 灰白短发，棕色毛衣背心 |
| the aunt / the uncle | 阿姨：短卷发，橙色上衣；叔叔：寸头，灰色 T 恤 |
| the baby | 胖乎乎的婴儿，淡黄色连体衣 |

**家庭肖像**（family portrait）：上面所有人站成一排合影。画家人类的词时，用同一张合影，**只有要学的那个人是彩色并带一圈柔和的黄色光晕，其他人变成浅灰色**。这样 mother、aunt、woman 这些词在图上能分清。

## 要注意的地方

- 选择题的三个干扰项来自同一主题，所以**同一主题里的图要能互相分清**：cup（带把手的马克杯）和 glass（透明玻璃杯），bag（手提布袋）和 schoolbag（双肩书包），desk（带抽屉的书桌）和 table（餐桌），house（房子外面）和 home（家里客厅），boat（小划艇）和 ship（大轮船），look 和 see，hot 和 sunny。
- 成对的反义词（big/small、open/close、up/down、long/short、new/old、fast/slow）用同样的东西，只是状态相反，方便孩子对比。
- 数字 1～10 画数得清的星星，数量必须准确，生成后逐张数一遍。11～20 不画，页面直接显示阿拉伯数字。
- 颜色词只靠颜色区分，颜色要纯正；white 要有轮廓线，否则在白底上看不见。
- 不画的词：词库里 `kind` 是 `abstract` 的词（a、the、because、should、today、here 这类），以及数字 11～20、整十数和序数词。
- 星期和月份不能写字，用“一排 7 格 / 3×4 共 12 格，只有第几格亮着”来表示，旁边配一个这一天或这个月的小场景。

## 第 1 级（启蒙，83 张）

| 文件 | 单词 | 中文 | 画什么（Subject） |
|---|---|---|---|
| hi.webp | hi | 嗨 | the girl giving a quick, small, cheerful wave to a friend while walking past |
| ok.webp | OK | 好 | the girl making the OK hand sign (thumb and index finger in a circle) with a wink |
| thank.webp | thank | 谢谢 | the girl receiving a wrapped present with both hands, bowing slightly, grateful smile |
| hello.webp | hello | 你好 | the boy facing the viewer, waving one hand high with a big welcoming smile |
| sorry.webp | sorry | 对不起 | the boy looking apologetic, hand behind his head, next to a cup of milk he knocked over |
| goodbye.webp | goodbye | 再见 | the boy at an open front door with his backpack on, turning back to wave goodbye |
| one.webp | one | 一 | exactly 1 yellow five-pointed star, centred |
| two.webp | two | 二 | exactly 2 identical yellow five-pointed stars in a neat row |
| three.webp | three | 三 | exactly 3 identical yellow five-pointed stars in a neat row |
| four.webp | four | 四 | exactly 4 identical yellow five-pointed stars in a neat row |
| five.webp | five | 五 | exactly 5 identical yellow five-pointed stars in a neat row |
| six.webp | six | 六 | exactly 6 identical yellow five-pointed stars in two neat rows of 3 |
| seven.webp | seven | 七 | exactly 7 identical yellow five-pointed stars, a row of 4 above a row of 3 |
| eight.webp | eight | 八 | exactly 8 identical yellow five-pointed stars in two neat rows of 4 |
| nine.webp | nine | 九 | exactly 9 identical yellow five-pointed stars in three neat rows of 3 |
| ten.webp | ten | 十 | exactly 10 identical yellow five-pointed stars in two neat rows of 5 |
| red.webp | red | 红色 | a big round splash of pure red paint with a red crayon lying across it |
| blue.webp | blue | 蓝色 | a big round splash of pure blue paint with a blue crayon lying across it |
| pink.webp | pink | 粉色 | a big round splash of pure pink paint with a pink crayon lying across it |
| black.webp | black | 黑色 | a big round splash of pure black paint with a black crayon lying across it |
| brown.webp | brown | 棕色 | a big round splash of pure brown paint with a brown crayon lying across it |
| green.webp | green | 绿色 | a big round splash of pure green paint with a green crayon lying across it |
| white.webp | white | 白色 | a big round splash of pure white paint with a grey outline, a white crayon lying across it |
| yellow.webp | yellow | 黄色 | a big round splash of pure yellow paint with a yellow crayon lying across it |
| arm.webp | arm | 手臂 | the boy standing, one arm raised; that whole arm in full colour with a soft yellow glow, the rest of him pale grey |
| ear.webp | ear | 耳朵 | close-up of a child's ear, side view of the head, the ear clearly the focus |
| eye.webp | eye | 眼睛 | close-up of one big friendly child's eye with eyelashes |
| leg.webp | leg | 腿 | the boy standing on one leg; that leg in full colour with a soft yellow glow, the rest of him pale grey |
| face.webp | face | 脸 | the girl's smiling face, front view, just the face filling the frame |
| foot.webp | foot | 脚 | a child's bare foot, side view, wiggling toes |
| hand.webp | hand | 手 | a child's open hand, palm facing the viewer, five fingers spread |
| head.webp | head | 头 | the boy standing; his whole head in full colour with a soft yellow glow, the rest of him pale grey |
| nose.webp | nose | 鼻子 | the girl's face with her finger touching the tip of her nose, the nose highlighted |
| mouth.webp | mouth | 嘴 | close-up of a child's smiling open mouth showing a few teeth |
| boy.webp | boy | 男孩 | the boy standing, full body, smiling |
| girl.webp | girl | 女孩 | the girl standing, full body, smiling |
| baby.webp | baby | 婴儿 | the baby sitting up, giggling, holding a rattle |
| father.webp | father | 父亲 | family portrait, only the father in colour with a soft yellow glow, everyone else pale grey |
| mother.webp | mother | 母亲 | family portrait, only the mother in colour with a soft yellow glow, everyone else pale grey |
| sister.webp | sister | 姐妹 | the boy and the girl side by side holding hands; the girl in colour with a soft yellow glow, the boy pale grey |
| brother.webp | brother | 兄弟 | the boy and the girl side by side holding hands; the boy in colour with a soft yellow glow, the girl pale grey |
| family.webp | family | 家庭 | family portrait: grandparents, parents, the boy, the girl and the baby, all in colour, hugging and smiling |
| bee.webp | bee | 蜜蜂 | a cute bee flying, striped body, small wings |
| cat.webp | cat | 猫 | a cute orange tabby cat sitting, full body |
| cow.webp | cow | 奶牛 | a cute black-and-white dairy cow standing, side view |
| dog.webp | dog | 狗 | a cute brown puppy sitting, wagging its tail |
| pig.webp | pig | 猪 | a cute pink pig standing, side view, curly tail |
| bear.webp | bear | 熊 | a cute brown bear standing on four legs, side view (a wild bear, not a teddy) |
| bird.webp | bird | 鸟 | a small round songbird perched on a short branch |
| duck.webp | duck | 鸭子 | a white duck with an orange beak, standing, side view |
| fish.webp | fish | 鱼 | an orange fish swimming, side view, a few bubbles |
| panda.webp | panda | 熊猫 | a giant panda sitting and eating bamboo |
| monkey.webp | monkey | 猴子 | a cute monkey hanging from a branch by one arm |
| rabbit.webp | rabbit | 兔子 | a white rabbit with long ears sitting, holding a carrot |
| egg.webp | egg | 鸡蛋 | one whole brown chicken egg next to one cracked open egg showing the yolk |
| cake.webp | cake | 蛋糕 | a round cream cake with strawberries on top |
| milk.webp | milk | 牛奶 | a milk carton (no writing) next to a full glass of white milk |
| rice.webp | rice | 米饭 | a bowl of steaming white rice with a pair of chopsticks resting on it |
| apple.webp | apple | 苹果 | one shiny red apple with a green leaf |
| orange.webp | orange | 橙子 | one whole orange fruit with a leaf, beside a cut half showing segments |
| banana.webp | banana | 香蕉 | one ripe yellow banana |
| bag.webp | bag | 包 | a simple cloth tote bag with two handles (not a backpack) |
| pen.webp | pen | 钢笔 | a ballpoint pen with its cap off, lying diagonally |
| book.webp | book | 书 | a closed hardback picture book with a plain colourful cover (no title) |
| ruler.webp | ruler | 尺子 | a straight wooden ruler with tick marks but no numbers |
| pencil.webp | pencil | 铅笔 | a sharpened yellow pencil with a pink eraser, lying diagonally |
| toy.webp | toy | 玩具 | a small heap of toys: building blocks, a toy car and a teddy bear |
| ball.webp | ball | 球 | a shiny red rubber ball, slightly bouncing |
| doll.webp | doll | 玩具娃娃 | a cloth doll with yarn hair and a little dress, sitting |
| kite.webp | kite | 风筝 | a colourful diamond-shaped kite flying, long ribbon tail, string trailing down |
| bed.webp | bed | 床 | a child's single bed with a pillow and a folded blanket |
| box.webp | box | 盒子 | a closed brown cardboard box |
| cup.webp | cup | 杯子 | a ceramic mug with a handle, steam rising |
| door.webp | door | 门 | a closed wooden front door with a round knob |
| sun.webp | sun | 太阳 | a bright smiling sun with short rays |
| moon.webp | moon | 月亮 | a glowing crescent moon on a small patch of dark blue night sky |
| star.webp | star | 星星 | one big twinkling star with sparkles on a small patch of dark blue night sky |
| tree.webp | tree | 树 | a leafy green tree with a brown trunk |
| i.webp | I | 我 | the boy pointing at his own chest with his thumb, proud smile |
| my.webp | my | 我的 | the girl hugging her own teddy bear tightly to her chest, happy and possessive |
| you.webp | you | 你 | the boy pointing straight out at the viewer with a friendly smile |
| no.webp | no | 不 | the boy shaking his head, arms crossed in an X in front of him |
| yes.webp | yes | 是 | the girl nodding happily, giving a thumbs up |

## 第 2 级（日常，150 张）

| 文件 | 单词 | 中文 | 画什么（Subject） |
|---|---|---|---|
| fine.webp | fine | 好的 | the boy standing tall, hands on hips, healthy cheerful smile |
| please.webp | please | 请 | the girl politely holding out an empty bowl towards an adult with both hands, slight bow |
| welcome.webp | welcome | 欢迎 | the mother at the open front door, arms wide, greeting arriving guests |
| colour.webp | colour | 颜色 | a painter's palette with many bright paint colours and a brush |
| hair.webp | hair | 头发 | the girl brushing her long black hair; the hair in full colour with a soft glow, the rest of her pale grey |
| body.webp | body | 身体 | the boy standing with arms out, his whole body outlined by a soft yellow glow |
| kid.webp | kid | 小孩 | three little kids running and laughing together |
| man.webp | man | 男人 | an adult man in casual clothes standing (not one of the family) |
| aunt.webp | aunt | 阿姨 | family portrait with the aunt and uncle added; only the aunt in colour with a soft yellow glow, everyone else pale grey |
| child.webp | child | 孩子 | a small child holding an adult's hand; the child in colour, the adult pale grey |
| friend.webp | friend | 朋友 | the boy and another boy with arms around each other's shoulders, laughing |
| uncle.webp | uncle | 叔叔 | family portrait with the aunt and uncle added; only the uncle in colour with a soft yellow glow, everyone else pale grey |
| woman.webp | woman | 女人 | an adult woman in casual clothes standing (not one of the family) |
| grandfather.webp | grandfather | 祖父 | family portrait, only the grandfather in colour with a soft yellow glow, everyone else pale grey |
| grandmother.webp | grandmother | 祖母 | family portrait, only the grandmother in colour with a soft yellow glow, everyone else pale grey |
| pet.webp | pet | 宠物 | the girl cuddling a kitten, with a pet food bowl and a pet bed next to her |
| tail.webp | tail | 尾巴 | a squirrel seen from behind, its big fluffy tail in full colour and glowing, the rest pale grey |
| horse.webp | horse | 马 | a brown horse standing, side view |
| mouse.webp | mouse | 老鼠 | a small grey mouse (the animal) nibbling a piece of cheese |
| sheep.webp | sheep | 绵羊 | a fluffy white sheep standing, side view |
| lion.webp | lion | 狮子 | a lion with a big mane sitting |
| tiger.webp | tiger | 老虎 | a striped tiger walking, side view |
| chicken.webp | chicken | 鸡 | a red-combed hen standing, side view |
| animal.webp | animal | 动物 | a group of animals together: an elephant, a lion, a rabbit and a bird |
| elephant.webp | elephant | 大象 | a grey elephant with its trunk raised |
| tea.webp | tea | 茶 | a Chinese teapot pouring green tea into a small teacup |
| food.webp | food | 食物 | a table spread with many dishes: rice, noodles, dumplings, fruit |
| meat.webp | meat | 肉 | a plate with a cooked piece of meat and a roasted chicken leg |
| soup.webp | soup | 汤 | a bowl of hot soup with a spoon, steam rising |
| bread.webp | bread | 面包 | a loaf of bread with two slices cut |
| fruit.webp | fruit | 水果 | a basket of mixed fruit: apple, banana, grapes, orange |
| grape.webp | grape | 葡萄 | a bunch of purple grapes with a leaf |
| juice.webp | juice | 果汁 | a glass of orange juice with a straw, half an orange beside it |
| ice-cream.webp | ice cream | 冰激凌 | an ice-cream cone with two scoops |
| candy.webp | candy | 糖果 | a few colourful wrapped sweets |
| noodle.webp | noodle | 面条 | a bowl of noodles with chopsticks lifting some noodles up |
| potato.webp | potato | 土豆 | two brown potatoes |
| tomato.webp | tomato | 西红柿 | one red tomato with a green stem |
| vegetable.webp | vegetable | 蔬菜 | a basket of vegetables: carrot, cabbage, cucumber, tomato |
| cap.webp | cap | 帽子 | a baseball cap with a peak, side view |
| coat.webp | coat | 外套 | a long warm winter coat with buttons, on a hanger |
| shoe.webp | shoe | 鞋 | a pair of children's sneakers |
| sock.webp | sock | 袜子 | a pair of striped socks |
| dress.webp | dress | 连衣裙 | a girl's dress laid flat, short sleeves, full skirt |
| shirt.webp | shirt | 衬衫 | a button-up shirt with a collar, on a hanger |
| skirt.webp | skirt | 短裙 | a pleated skirt laid flat |
| shorts.webp | shorts | 短裤 | a pair of shorts laid flat |
| clothes.webp | clothes | 衣服 | a small clothes rack with several garments hanging: a shirt, a dress, a coat |
| sweater.webp | sweater | 毛衣 | a thick knitted sweater laid flat, visible knit pattern |
| trousers.webp | trousers | 裤子 | a pair of long trousers laid flat |
| map.webp | map | 地图 | an unfolded paper map with roads, rivers and a red location pin (no words) |
| desk.webp | desk | 书桌 | a student's writing desk with a drawer, a desk lamp and a pencil cup |
| school.webp | school | 学校 | a school building with a flagpole and a gate (no signs or writing) |
| paper.webp | paper | 纸 | a small stack of blank white paper sheets |
| student.webp | student | 学生 | the boy in a school uniform at a desk, raising his hand to answer |
| teacher.webp | teacher | 老师 | a friendly female teacher standing by a blackboard, holding a pointer |
| classroom.webp | classroom | 教室 | a classroom interior: rows of desks facing a blackboard, windows on the side, no people |
| schoolbag.webp | schoolbag | 书包 | a children's backpack with two shoulder straps |
| blackboard.webp | blackboard | 黑板 | a green-black blackboard on a wall with a chalk drawing of a flower and chalk on the ledge (no writing) |
| gift.webp | gift | 礼物 | a wrapped gift box with a big ribbon bow |
| ping-pong.webp | ping-pong | 乒乓球 | a table-tennis paddle and a small white ball |
| robot.webp | robot | 机器人 | a friendly toy robot with square head and antenna |
| football.webp | football | 足球 | a black-and-white soccer ball on grass |
| piano.webp | piano | 钢琴 | an upright piano with its keys showing |
| basketball.webp | basketball | 篮球 | an orange basketball |
| tv.webp | TV | 电视 | a flat-screen TV showing a simple cartoon landscape |
| fan.webp | fan | 风扇 | an electric standing fan |
| home.webp | home | 家 | a cosy living room seen inside: the family on a sofa, warm lamp light |
| room.webp | room | 房间 | an empty simple room: floor, walls, a window and a door, no people |
| wall.webp | wall | 墙 | a short red brick wall |
| chair.webp | chair | 椅子 | a wooden chair, side view |
| clock.webp | clock | 钟 | a round wall clock with hands but no numbers (dots instead) |
| floor.webp | floor | 地板 | the boy sitting on a wooden floor playing; the floor in full colour and glowing, the rest pale grey |
| glass.webp | glass | 玻璃杯 | an empty clear drinking glass (no handle) |
| house.webp | house | 房子 | the outside of a small house with a red roof, door and windows |
| light.webp | light | 灯 | a ceiling lamp switched on, glowing warmly |
| phone.webp | phone | 电话 | a smartphone with a plain bright screen |
| table.webp | table | 桌子 | a dining table with four legs, plates and bowls on it |
| window.webp | window | 窗户 | an open window with curtains, blue sky outside |
| computer.webp | computer | 电脑 | a desktop computer: monitor, keyboard and mouse |
| bus.webp | bus | 公共汽车 | a city bus, side view |
| car.webp | car | 小汽车 | a small family car, side view |
| bike.webp | bike | 自行车 | a bicycle, side view |
| boat.webp | boat | 小船 | a small wooden rowing boat with oars on water |
| ship.webp | ship | 轮船 | a big ocean ship on waves |
| plane.webp | plane | 飞机 | a passenger plane flying in the sky |
| train.webp | train | 火车 | a train with three carriages on a track, side view |
| taxi.webp | taxi | 出租车 | a yellow taxi with a roof light (no lettering), side view |
| ice.webp | ice | 冰 | a few clear ice cubes |
| sea.webp | sea | 海 | blue sea waves stretching to the horizon, a seagull |
| fire.webp | fire | 火 | a small campfire with orange flames and logs |
| hill.webp | hill | 小山 | a green rolling hill with a little tree on top |
| lake.webp | lake | 湖 | a calm lake surrounded by trees, mountains behind |
| grass.webp | grass | 草 | a patch of green grass with a few blades close up |
| plant.webp | plant | 植物 | a green potted plant |
| river.webp | river | 河 | a river winding through green fields |
| water.webp | water | 水 | clear blue water pouring and splashing, a big water drop |
| flower.webp | flower | 花 | one red flower with green leaves |
| hot.webp | hot | 热的 | the boy sweating under a blazing sun, fanning himself, red cheeks |
| cold.webp | cold | 冷的 | the girl shivering in a scarf and hat, snowflakes around her |
| rain.webp | rain | 雨 | rain falling from a grey cloud onto puddles |
| snow.webp | snow | 雪 | snowflakes falling on a snowy ground |
| sunny.webp | sunny | 晴朗的 | a bright blue sky with the sun shining over green grass, no clouds |
| windy.webp | windy | 有风的 | a tree bending in strong wind, leaves blowing, swirling wind lines |
| cloudy.webp | cloudy | 多云的 | a sky full of grey and white clouds hiding the sun |
| zoo.webp | zoo | 动物园 | a zoo gate (no sign) with a giraffe and an elephant visible behind it |
| park.webp | park | 公园 | a park: path, trees, a bench and a pond |
| shop.webp | shop | 商店 | a small shop front with goods displayed in the window (no sign or writing) |
| in.webp | in | 在…里 | a cat sitting inside a cardboard box |
| on.webp | on | 在…上 | a cat sitting on top of a closed cardboard box |
| up.webp | up | 向上 | a red balloon floating upwards, with a big upward arrow beside it |
| down.webp | down | 向下 | the girl sliding down a slide, with a big downward arrow beside it |
| under.webp | under | 在…下面 | a cat hiding under a table |
| eat.webp | eat | 吃 | the boy eating rice from a bowl with chopsticks |
| fly.webp | fly | 飞 | a bird flying with wings spread wide |
| run.webp | run | 跑 | the boy running fast |
| see.webp | see | 看见 | the girl with wide surprised eyes, seeing a rainbow appear |
| sit.webp | sit | 坐 | the boy sitting on a chair |
| draw.webp | draw | 画 | the girl drawing a sun with crayons on paper |
| jump.webp | jump | 跳 | the boy jumping high in the air, arms up |
| like.webp | like | 喜欢 | the girl hugging a puppy, small hearts floating around |
| look.webp | look | 看 | the boy with a hand shading his eyes, looking far into the distance |
| play.webp | play | 玩 | the boy and the girl playing with building blocks together |
| read.webp | read | 读 | the girl reading a picture book (pages without words) |
| sing.webp | sing | 唱 | the girl singing with her mouth open, music notes floating |
| swim.webp | swim | 游泳 | the boy swimming in a pool with goggles |
| walk.webp | walk | 走 | the boy walking along a path |
| close.webp | close | 关上 | the boy closing a door |
| dance.webp | dance | 跳舞 | the girl dancing, twirling her skirt |
| drink.webp | drink | 喝 | the boy drinking water from a glass |
| sleep.webp | sleep | 睡觉 | the girl asleep in bed, a crescent moon by the window |
| stand.webp | stand | 站 | the girl standing up straight beside a chair |
| write.webp | write | 写 | the boy writing in a notebook with a pencil (no visible writing) |
| open.webp | open | 打开 | the boy opening a door (same door as "close") |
| big.webp | big | 大的 | a big elephant next to a tiny mouse; the elephant glowing |
| new.webp | new | 新的 | a shiny new toy car with sparkles next to an old scratched one; the new one glowing |
| old.webp | old | 旧的 | a shiny new toy car next to an old scratched dented one; the old one glowing |
| fast.webp | fast | 快的 | a race car speeding with motion lines |
| good.webp | good | 好的 | the teacher putting a gold star sticker on the boy's homework, the boy beaming |
| long.webp | long | 长的 | a very long pencil next to a very short pencil; the long one glowing |
| slow.webp | slow | 慢的 | a snail crawling slowly on a leaf |
| tall.webp | tall | 高的 | a tall giraffe next to a small rabbit; the giraffe glowing |
| short.webp | short | 短的；矮的 | a very long pencil next to a very short pencil; the short one glowing |
| small.webp | small | 小的 | a big elephant next to a tiny mouse; the mouse glowing |
| sad.webp | sad | 难过的 | the boy looking sad with a small tear, holding a broken toy |
| happy.webp | happy | 高兴的 | the girl jumping with joy, huge smile |
| he.webp | he | 他 | the girl pointing at the boy standing a little way off; the boy glowing |
| she.webp | she | 她 | the boy pointing at the girl standing a little way off; the girl glowing |
| we.webp | we | 我们 | the boy, the girl and two friends pointing at themselves together, smiling |
| they.webp | they | 他们 | the boy pointing at a group of children playing in the distance; the group glowing |

## 第 3 级（进阶，167 张）

| 文件 | 单词 | 中文 | 画什么（Subject） |
|---|---|---|---|
| ill.webp | ill | 生病的 | the boy lying in bed with a thermometer in his mouth and a wet towel on his forehead |
| hurt.webp | hurt | 受伤；疼 | the girl sitting on the ground holding her scraped knee, a little tear, a bandage nearby |
| healthy.webp | healthy | 健康的 | the boy jogging happily with rosy cheeks, holding an apple |
| age.webp | age | 年龄 | a birthday cake with exactly seven lit candles, the boy smiling behind it |
| name.webp | name | 名字 | the girl pointing proudly at a blank name badge on her chest (badge has no writing) |
| cousin.webp | cousin | 堂（表）兄弟姐妹 | the boy standing next to his cousin; the cousin in colour with a soft yellow glow, the boy pale grey; the aunt and uncle stand behind in pale grey |
| parent.webp | parent | 父（母）亲 | family portrait; only the father and the mother in colour with a soft yellow glow, everyone else pale grey |
| people.webp | people | 人们 | a crowd of many different people walking together: old and young, men and women, children |
| lunch.webp | lunch | 午饭 | a school lunch tray with rice, vegetables, meat and soup, a midday sun in the window |
| dinner.webp | dinner | 晚饭 | the family eating dinner together at a round table in the evening, warm lamp light, dark window |
| breakfast.webp | breakfast | 早饭 | a breakfast table with milk, a fried egg, bread and porridge, morning sunlight |
| pe.webp | PE | 体育课 | children in sports clothes doing exercises on a school playground with a teacher |
| art.webp | art | 美术 | an easel with a colourful painting, paint brushes and a palette |
| word.webp | word | 单词 | an open picture dictionary showing small pictures next to wavy grey lines (no readable letters) |
| class.webp | class | 班级；课 | a class of students sitting at their desks facing the teacher, seen from the back of the room |
| learn.webp | learn | 学习 | the boy learning to ride a bicycle while the father holds the seat |
| maths.webp | maths | 数学 | an abacus, a set square, a compass and building blocks arranged together |
| music.webp | music | 音乐 | a drum, a small guitar and a recorder with music notes floating above them |
| study.webp | study | 学习 | the girl studying at her desk with open books and a desk lamp, concentrating |
| lesson.webp | lesson | 课 | the teacher giving a lesson at the blackboard while students listen and take notes |
| letter.webp | letter | 信；字母 | a sealed paper envelope with a stamp, a folded letter peeking out (no writing) |
| chinese.webp | Chinese | 中文；中国的 | a Chinese calligraphy brush, an ink stone and a sheet of red paper (no characters written) |
| english.webp | English | 英语 | an open book with a small British flag and a small American flag standing beside it |
| science.webp | science | 科学 | a magnifying glass, a test tube with green liquid, a small plant and a microscope |
| question.webp | question | 问题 | the girl with a puzzled face and a big question mark floating above her head (the question mark is allowed) |
| playground.webp | playground | 操场 | a school playground with a slide, swings and a climbing frame |
| film.webp | film | 电影 | a film clapperboard (blank), a film reel and a bucket of popcorn |
| game.webp | game | 游戏；比赛 | the boy and the girl playing a board game with dice on the floor |
| song.webp | song | 歌曲 | a radio with colourful music notes flowing out |
| sport.webp | sport | 运动 | a football, a basketball, a tennis racket, a skipping rope and a gold medal |
| party.webp | party | 聚会 | children at a party with balloons, paper hats and streamers |
| story.webp | story | 故事 | the grandmother reading a story to the boy and the girl sitting on her lap |
| birthday.webp | birthday | 生日 | the girl wearing a party hat in front of a birthday cake with candles, presents around |
| holiday.webp | holiday | 假期 | the family on a beach holiday with a suitcase, sun hats and a beach umbrella |
| card.webp | card | 卡片 | a folded greeting card with a big heart on the front |
| money.webp | money | 钱 | a few gold coins and paper banknotes (no readable writing or numbers) |
| photo.webp | photo | 照片 | a camera next to a printed photo of a smiling family |
| candle.webp | candle | 蜡烛 | one lit candle with a small flame |
| toilet.webp | toilet | 厕所 | a clean white toilet with the lid open |
| kitchen.webp | kitchen | 厨房 | a kitchen with a stove, pots, a sink and cupboards, no people |
| picture.webp | picture | 图画；照片 | a framed painting of a landscape hanging on a wall |
| umbrella.webp | umbrella | 雨伞 | an open red umbrella |
| cool.webp | cool | 凉爽的；酷 | the girl in a light jacket enjoying a cool breeze, a few autumn leaves blowing |
| warm.webp | warm | 温暖的 | the boy wrapped in a blanket holding a hot drink by a cosy heater |
| spring.webp | spring | 春天 | a spring scene: cherry blossom tree, green grass, tulips and a swallow |
| autumn.webp | autumn | 秋天 | an autumn scene: orange and yellow leaves falling from a tree, a pile of leaves |
| season.webp | season | 季节 | a circle divided into four parts showing the same tree in spring, summer, autumn and winter |
| summer.webp | summer | 夏天 | a summer scene: bright sun, the boy in shorts eating watermelon under a tree |
| winter.webp | winter | 冬天 | a winter scene: the girl in a scarf building a snowman, snow falling |
| weather.webp | weather | 天气 | a group of weather pictures together: a sun, a cloud, raindrops, a snowflake and wind swirls |
| farm.webp | farm | 农场 | a farm with a red barn, a tractor, fields and a cow and a chicken |
| beach.webp | beach | 海滩 | a sandy beach with waves, a bucket and spade and a sandcastle |
| world.webp | world | 世界 | a globe showing the continents and oceans |
| street.webp | street | 街道 | a city street with shops, a crossing, trees and cars (no signs or writing) |
| city.webp | city | 城市 | a city skyline with tall buildings, a bridge and a park |
| china.webp | China | 中国 | the Great Wall winding over green mountains |
| garden.webp | garden | 花园 | a garden with flower beds, a small path, a watering can and butterflies |
| cinema.webp | cinema | 电影院 | the inside of a cinema: rows of red seats facing a big glowing screen |
| library.webp | library | 图书馆 | a library with tall bookshelves and children reading at a table |
| hospital.webp | hospital | 医院 | a hospital building with a red cross on it and an ambulance outside (the red cross is allowed) |
| supermarket.webp | supermarket | 超市 | a supermarket aisle with shelves of food and a shopping trolley |
| job.webp | job | 工作 | three workers standing side by side: a cook in a white hat, a firefighter and a builder in a helmet |
| work.webp | work | 工作 | the father working at a laptop at his office desk |
| nurse.webp | nurse | 护士 | a friendly nurse in a light blue uniform holding a clipboard |
| doctor.webp | doctor | 医生 | a friendly doctor in a white coat with a stethoscope |
| driver.webp | driver | 司机 | a bus driver sitting at the steering wheel of a bus |
| farmer.webp | farmer | 农民 | a farmer with a straw hat holding a basket of vegetables in a field |
| police.webp | police | 警察 | a friendly police officer in uniform giving a salute |
| worker.webp | worker | 工人 | a construction worker in a yellow helmet and vest holding a toolbox |
| astronaut.webp | astronaut | 宇航员 | an astronaut in a white spacesuit floating among stars |
| day.webp | day | 天，日 | a bright daytime scene: blue sky, sun, the boy and the girl playing outside |
| hour.webp | hour | 小时 | a round clock with no numbers, the minute hand drawn with a full circular arrow showing one full turn |
| late.webp | late | 迟的 | the boy running towards a school gate that is closing, a clock above showing a worried time |
| time.webp | time | 时间 | an hourglass next to a round clock with no numbers |
| week.webp | week | 星期，周 | a row of seven small calendar squares, all in bright different colours |
| year.webp | year | 年 | the same tree shown four times in a row: spring, summer, autumn, winter |
| month.webp | month | 月 | a calendar page with a grid of about thirty small squares (no numbers or words) |
| night.webp | night | 夜晚 | a night sky with the moon and stars over sleeping houses |
| early.webp | early | 早的 | the boy getting up at sunrise, stretching, a rooster crowing on the fence |
| minute.webp | minute | 分钟 | a round clock with no numbers, the minute hand moving a tiny step with a short curved arrow |
| evening.webp | evening | 晚上 | a sunset over the hills, the family walking home, lights coming on in the windows |
| morning.webp | morning | 早上 | the morning sun rising, the girl brushing her teeth by a bright window |
| oclock.webp | o'clock | ……点钟 | a round clock with no numbers (dots instead) showing exactly three o'clock: the long hand straight up, the short hand pointing right |
| afternoon.webp | afternoon | 下午 | a sunny afternoon: the children flying kites in the park, the sun high in the west |
| monday.webp | Monday | 星期一 | a row of seven small calendar squares; only the 1st square (far left) glowing in colour, others pale grey; the boy with his schoolbag walking to school beside it |
| tuesday.webp | Tuesday | 星期二 | a row of seven small calendar squares; only the 2nd square from the left glowing in colour, others pale grey; the girl at her school desk beside it |
| wednesday.webp | Wednesday | 星期三 | a row of seven small calendar squares; only the 3rd square from the left (the middle-left) glowing in colour, others pale grey; children in a music lesson beside it |
| thursday.webp | Thursday | 星期四 | a row of seven small calendar squares; only the 4th square (exactly in the middle) glowing in colour, others pale grey; the boy reading in the library beside it |
| friday.webp | Friday | 星期五 | a row of seven small calendar squares; only the 5th square from the left glowing in colour, others pale grey; the girl waving goodbye at the school gate beside it |
| saturday.webp | Saturday | 星期六 | a row of seven small calendar squares; only the 6th square from the left glowing in colour, others pale grey; the boy and the girl playing football in the park beside it |
| sunday.webp | Sunday | 星期日 | a row of seven small calendar squares; only the 7th square (far right) glowing in colour, others pale grey; the family having a picnic beside it |
| far.webp | far | 远的 | the boy on a path looking at a tiny house far away on the horizon |
| out.webp | out | 出去；在外面 | a cat jumping out of a cardboard box |
| top.webp | top | 顶部 | a cat sitting on the very top of a tall bookshelf; the top shelf glowing |
| back.webp | back | 后面；回来 | the boy seen from behind, his back facing the viewer, wearing his backpack |
| left.webp | left | 左边 | the boy facing the viewer raising his left hand (on the right side of the picture); the raised hand glowing |
| near.webp | near | 在……附近 | a cat sitting very near the boy's feet; the cat glowing |
| front.webp | front | 前面 | a cat sitting in front of a cardboard box |
| right.webp | right | 右边；正确的 | the boy facing the viewer raising his right hand (on the left side of the picture); the raised hand glowing |
| over.webp | over | 在……上方；结束 | a bird flying over the roof of a house |
| behind.webp | behind | 在……后面 | a cat peeking out from behind a cardboard box |
| beside.webp | beside | 在……旁边 | a cat sitting beside a cardboard box |
| middle.webp | middle | 中间 | three cats sitting in a row; the middle cat glowing, the other two pale grey |
| between.webp | between | 在……中间 | a cat sitting between two cardboard boxes |
| do.webp | do | 做 | the boy doing his homework at his desk, focused |
| go.webp | go | 去 | the boy walking away towards the school gate with his schoolbag, a forward arrow on the path |
| ask.webp | ask | 问 | the girl asking the mother a question, pointing at a picture book, curious face |
| buy.webp | buy | 买 | the mother paying coins at a fruit stall and receiving a bag of apples |
| cry.webp | cry | 哭 | the boy crying with big tears |
| cut.webp | cut | 切；剪 | the girl cutting a sheet of coloured paper with child scissors |
| get.webp | get | 得到 | the boy receiving a parcel from a delivery man at the door |
| put.webp | put | 放 | the girl putting a book into her schoolbag |
| say.webp | say | 说 | the boy saying something cheerfully, an empty speech bubble beside his mouth |
| try.webp | try | 尝试 | the boy on tiptoe trying hard to reach a cookie jar on a high shelf |
| use.webp | use | 使用 | the girl using a spoon to eat soup |
| win.webp | win | 赢 | the boy holding up a golden trophy, confetti falling |
| call.webp | call | 打电话；叫 | the girl making a phone call with a smartphone, smiling |
| come.webp | come | 来 | the mother waving the boy to come; the boy running towards her |
| cook.webp | cook | 做饭；厨师 | the father cooking vegetables in a wok on the stove |
| find.webp | find | 找到 | the boy finding a lost toy car under the sofa with a torch |
| give.webp | give | 给 | the boy giving a flower to the grandmother |
| have.webp | have | 有；吃 | the boy happily showing two apples in his hands |
| help.webp | help | 帮助 | the boy helping the grandmother carry a bag of shopping |
| live.webp | live | 住；生活 | a house cut open like a doll's house showing the family living inside |
| make.webp | make | 做，制作 | the girl making a paper aeroplane |
| meet.webp | meet | 遇见 | two children meeting and shaking hands, smiling |
| move.webp | move | 移动；搬家 | the boy pushing a big box across the floor |
| sell.webp | sell | 卖 | a fruit seller at a market stall handing fruit to a customer |
| stop.webp | stop | 停 | a car stopping at a red traffic light, the boy waiting on the pavement |
| take.webp | take | 拿；带走 | the girl taking a cookie from a plate |
| talk.webp | talk | 谈话 | the boy and the girl talking to each other on a bench, with empty speech bubbles |
| tell.webp | tell | 告诉 | the grandfather telling the boy a secret, hand cupped to the boy's ear |
| turn.webp | turn | 转；轮到 | a car turning at a corner with a curved arrow |
| wait.webp | wait | 等待 | the boy waiting at a bus stop, looking at his watch |
| wake.webp | wake | 醒来 | the girl waking up in bed, stretching, an alarm clock ringing beside her |
| want.webp | want | 想要 | the boy pressing his face to a shop window, longing for an ice-cream cone inside |
| wash.webp | wash | 洗 | the girl washing her hands with soap bubbles under a tap |
| wear.webp | wear | 穿；戴 | the boy putting on a coat |
| bring.webp | bring | 带来 | a dog bringing a ball to the boy in its mouth |
| catch.webp | catch | 接住；抓住 | the boy catching a ball with both hands |
| speak.webp | speak | 说（语言） | the teacher speaking into a microphone in front of the class |
| watch.webp | watch | 观看；手表 | the family watching TV together on the sofa |
| answer.webp | answer | 回答；答案 | the boy standing up at his desk answering the teacher, a light bulb above his head |
| listen.webp | listen | 听 | the girl listening to music with big headphones, eyes closed |
| bad.webp | bad | 坏的 | a rotten brown apple with flies buzzing around it |
| cute.webp | cute | 可爱的 | a very cute kitten with big round eyes |
| nice.webp | nice | 好的 | the girl sharing her snack with a friend, both smiling |
| thin.webp | thin | 瘦的；薄的 | a very thin cat next to a fat cat; the thin cat glowing |
| clean.webp | clean | 干净的；打扫 | a sparkling clean white plate with shine marks |
| great.webp | great | 很棒的 | the boy giving a big thumbs up with fireworks behind him |
| young.webp | young | 年轻的 | a young puppy next to an old dog; the puppy glowing |
| strong.webp | strong | 强壮的 | the boy flexing his arm muscles and lifting a big toy dumbbell |
| easy.webp | easy | 容易的 | the girl easily stacking two big blocks with a relaxed smile |
| dirty.webp | dirty | 脏的 | the boy covered in mud after playing, muddy footprints |
| heavy.webp | heavy | 重的 | the boy straining to lift a very heavy box, red face |
| quiet.webp | quiet | 安静的 | the girl in a library putting her finger to her lips |
| little.webp | little | 小的；一点 | a little kitten sitting in the palm of a hand |
| lovely.webp | lovely | 可爱的 | a lovely garden with flowers, butterflies and a little bunny |
| beautiful.webp | beautiful | 美丽的 | a beautiful peacock spreading its colourful tail |
| kind.webp | kind | 友好的；种类 | the boy kindly helping a fallen child stand up |
| love.webp | love | 爱 | the mother hugging the girl with small hearts around them |
| tired.webp | tired | 累的 | the boy yawning with droopy eyes, slumped at his desk |
| busy.webp | busy | 忙的 | the mother cooking, talking on the phone and holding the baby at the same time |
| angry.webp | angry | 生气的 | the boy angry with a red face and clenched fists, a little steam above his head |
| clever.webp | clever | 聪明的 | the girl finishing a jigsaw puzzle, a light bulb above her head |
| hungry.webp | hungry | 饿的 | the boy holding an empty bowl, his tummy rumbling, looking at food |
| excited.webp | excited | 兴奋的 | the boy and the girl jumping excitedly at the gate of an amusement park |

## 第 4 级（提高，48 张）

| 文件 | 单词 | 中文 | 画什么（Subject） |
|---|---|---|---|
| subject.webp | subject | 学科 | a stack of school books with small pictures on the covers: a paint brush, a music note, a globe, a test tube and an abacus (no words) |
| chore.webp | chore | 家务活 | the boy taking out the rubbish and the girl folding clothes at home |
| travel.webp | travel | 旅行 | the family pulling suitcases towards a plane at the airport |
| exercise.webp | exercise | 锻炼；练习 | the girl doing jumping jacks on the grass |
| email.webp | email | 电子邮件 | an envelope flying out of a laptop screen |
| internet.webp | Internet | 互联网 | a globe connected by glowing lines to a phone, a laptop and a tablet |
| air.webp | air | 空气 | the girl taking a deep breath of fresh air in a park, light breeze swirls around her |
| earth.webp | earth | 地球 | the planet Earth seen from space |
| space.webp | space | 太空 | a rocket flying among planets and stars in deep space |
| place.webp | place | 地方 | a big red location pin standing on a small round piece of landscape |
| hometown.webp | hometown | 家乡 | a small village with old houses by a river, the family arriving with bags to visit |
| january.webp | January | 一月 | a grid of twelve small squares in 3 rows of 4; only the 1st square (top left) glowing in colour, others pale grey; a snowman beside the grid |
| february.webp | February | 二月 | a grid of twelve small squares in 3 rows of 4; only the 2nd square (top row) glowing in colour, others pale grey; red Chinese lanterns and dumplings beside the grid |
| march.webp | March | 三月 | a grid of twelve small squares in 3 rows of 4; only the 3rd square (top row) glowing in colour, others pale grey; a kite and spring flowers beside the grid |
| april.webp | April | 四月 | a grid of twelve small squares in 3 rows of 4; only the 4th square (top right) glowing in colour, others pale grey; spring rain and an umbrella beside the grid |
| may.webp | May | 五月 | a grid of twelve small squares in 3 rows of 4; only the 5th square (middle row, first) glowing in colour, others pale grey; blooming flowers beside the grid |
| june.webp | June | 六月 | a grid of twelve small squares in 3 rows of 4; only the 6th square (middle row, second) glowing in colour, others pale grey; balloons for Children's Day beside the grid |
| july.webp | July | 七月 | a grid of twelve small squares in 3 rows of 4; only the 7th square (middle row, third) glowing in colour, others pale grey; a beach ball and the sun beside the grid |
| august.webp | August | 八月 | a grid of twelve small squares in 3 rows of 4; only the 8th square (middle row, last) glowing in colour, others pale grey; a slice of watermelon beside the grid |
| september.webp | September | 九月 | a grid of twelve small squares in 3 rows of 4; only the 9th square (bottom row, first) glowing in colour, others pale grey; a schoolbag beside the grid |
| october.webp | October | 十月 | a grid of twelve small squares in 3 rows of 4; only the 10th square (bottom row, second) glowing in colour, others pale grey; red maple leaves beside the grid |
| november.webp | November | 十一月 | a grid of twelve small squares in 3 rows of 4; only the 11th square (bottom row, third) glowing in colour, others pale grey; bare tree branches and a scarf beside the grid |
| december.webp | December | 十二月 | a grid of twelve small squares in 3 rows of 4; only the 12th square (bottom right) glowing in colour, others pale grey; snowflakes and a warm hot pot beside the grid |
| feel.webp | feel | 感觉 | the girl with closed eyes gently touching a soft fluffy rabbit |
| hear.webp | hear | 听见 | the boy cupping his hand to his ear, hearing a bird singing in a tree |
| show.webp | show | 展示；演出 | the girl proudly showing her drawing to the mother |
| share.webp | share | 分享 | the boy and his friend sharing a pizza, each taking a slice |
| sweep.webp | sweep | 扫 | the boy sweeping the floor with a broom and dustpan |
| begin.webp | begin | 开始 | children at a starting line beginning a race as a flag drops |
| hurry.webp | hurry | 赶快 | the boy hurrying with toast in his mouth, running to catch the school bus |
| visit.webp | visit | 拜访；参观 | the family visiting the grandparents, knocking at their door with a gift |
| best.webp | best | 最好的 | the boy standing on the highest step of a podium with a gold medal |
| free.webp | free | 空闲的；免费的 | a bird flying out of an open cage into the sky |
| hard.webp | hard | 努力地；硬的 | the boy straining to open a very tight jar lid |
| safe.webp | safe | 安全的 | the girl wearing a helmet holding the mother's hand while crossing at a zebra crossing |
| wrong.webp | wrong | 错误的 | the boy looking puzzled with his shoes on the wrong feet |
| tidy.webp | tidy | 整洁的；整理 | a very tidy child's bedroom, everything neat in its place |
| famous.webp | famous | 著名的 | a famous singer on a stage with spotlights and a crowd taking photos |
| careful.webp | careful | 小心的 | the girl carrying a very full glass of water slowly and carefully on tiptoe |
| difficult.webp | difficult | 困难的 | the boy scratching his head in front of a huge jigsaw puzzle |
| favourite.webp | favourite | 最喜欢的 | the girl picking one strawberry ice cream from a row of many flavours, hearts around her choice |
| wonderful.webp | wonderful | 精彩的 | colourful fireworks over a city at night, the children watching amazed |
| interesting.webp | interesting | 有趣的 | the boy reading a book with wide sparkling eyes, little stars around him |
| wish.webp | wish | 希望；祝愿 | the girl with closed eyes and hands together making a wish at a shooting star |
| worry.webp | worry | 担心 | the girl looking worried, biting her lip, a small grey cloud above her head |
| helpful.webp | helpful | 乐于助人的 | the girl helping to set the dinner table with bowls and chopsticks |
| half.webp | half | 一半 | an orange cut in half; one half glowing |
| pair.webp | pair | 一双，一对 | a pair of matching red mittens |
