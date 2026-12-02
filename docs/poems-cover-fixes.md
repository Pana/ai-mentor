# 古诗封面待修清单

封面图上写着诗题和诗句，是画图模型写的字，有的写错了。孩子会照着封面认字，所以错字必须改掉。

- **当前状态**（2026-12-02）：117 首有封面，其中 **32 首画上的字有错**（下面第一张表；两处《游子吟》共用一张图，实际要重做 31 张），16 首有不算错的小问题（第二张表，可改可不改），**8 首还没有封面**（第三张表）。
- **以哪里为准**：错在哪里记在 `scripts/poems/covers.json` 每首的 `fix` 字段里，这份清单是从它整理出来的；改好一首就删掉那首的 `fix`，再更新这份清单。
- **对照的原文**：课本版（`server/src/poems-school.json`）和考级清单（`server/src/poems-levels.json`），不是网上的通行本（比如《出塞》课本是「度阴山」）。
- 原图都在和仓库同级的素材目录 `ai-mentor-sucai/` 下，表里的路径相对这个目录。

## 改好一张之后

1. 新图放进素材目录：用同名文件覆盖原图，或者放一个新文件（比如放进 `poem-covers-2/`）。
2. 告诉 Claude：会逐字核对新图上的字，改 `covers.json`（换文件名、删掉 `fix`），运行 `node scripts/poems/build-covers.mjs` 重新生成，把要上传的图放到 `ai-mentor-sucai/oss上传/` 下一个单独的文件夹，再提交 `covers.json` 和 `server/src/poems-covers.json`。
3. 把那个文件夹里的图传到 OSS 的封面目录，覆盖旧的。

## 一、画上的字有错（32 首、31 张图，要重做）

| 编号 | 诗 | 在哪 | 错在哪里 | 现在用的原图 |
|---|---|---|---|---|
| s1a02 | 画 | 一年级上册 | 「春去花依旧」应为「春去花还在」；没写朝代作者 | `poem-covers/Chinese_fine_line_art_illustration_51d9ba38.jpg` |
| s1b05 | 池上 | 一年级下册 | 「不知隐迹迹」应为「不解藏踪迹」，「浮萍一路写」应为「浮萍一道开」 | `poem-covers/Child_steering_boat_on_lotus_225dd46a.jpg` |
| s2a04 | 望庐山瀑布 | 二年级上册 | 题目漏了「布」（另一张 #121 的诗句是乱码，不能用） | `poem-covers/Chinese_style_waterfall_illustra…_8d844935.jpg` |
| s3a06 | 早发白帝城 | 三年级上册 | 「岸岸猿声啼不止」应为「两岸猿声啼不住」 | `poem-covers/Boat_sailing_down_Yangtze_river_68ef4590.jpg` |
| s3b04 | 忆江南 | 三年级下册 | 「风景旧曾知」应为「风景旧曾谙」 | `poem-covers/Gongbi_illustration_of_Yi_Jiang_c98ee825.jpg` |
| s3b08 | 滁州西涧 | 三年级下册 | 「之上黄鹂深树鸣」应为「上有黄鹂深树鸣」，「鹂」是造出来的字 | `poem-covers/Chinese_poetry_illustration_by_s…_bd13e3ee.jpg` |
| s3b09 | 大林寺桃花 | 三年级下册 | 「长恨春去无觅处」应为「长恨春归无觅处」 | `poem-covers/Peach_blossoms_at_mountain_temple_43169d56.jpg` |
| s4a01 | 暮江吟 | 四年级上册 | 「半江瑟色半江红」应为「半江瑟瑟半江红」 | `poem-covers/Chinese_illustration_for_Mu_Jian…_cafc5092.jpg` |
| s4a03 | 雪梅 | 四年级上册 | 「诗人搁笔费评章」应为「骚人阁笔费评章」 | `poem-covers/Chinese_illustration_of_snow_and…_1595b8ba.jpg` |
| s4a04 | 赠刘景文 | 四年级上册 | 「荷枯已无捧雨盖」应为「荷尽已无擎雨盖」，「年年好景君须记」应为「一年好景君须记」 | `poem-covers/Chinese_fine_line_autumn_illustr…_0f92e165.jpg` |
| s4b04 | 卜算子·咏梅 | 四年级下册 | 「已上百丈冰」应为「已是悬崖百丈冰」，「俏不争春」应为「俏也不争春」，「只是报春来」应为「只把春来报」，「她相中笑」应为「她在丛中笑」 | `poem-covers/Plum_blossoms_blooming_on_cliffs_e04b1d60.jpg` |
| s4b06 | 蜂 | 四年级下册 | 「无论平地与山尖」应为「不论平地与山尖」 | `poem-covers/Honeybees_collecting_nectar_from…_07b973cf.jpg` |
| s4b08 | 芙蓉楼送辛渐 | 四年级下册 | 「洛阳亲友若相问」应为「洛阳亲友如相问」 | `poem-covers/Friends_saying_farewell_on_river_14d9c33d.jpg` |
| s4b09 | 塞下曲 | 四年级下册 | 「欲以轻骑追」应为「欲将轻骑逐」 | `poem-covers/Cavalry_soldiers_chasing_in_snow_644f5d9d.jpg` |
| s5a03 | 题临安邸 | 五年级上册 | 「山外青山楼外楼」写了两遍 | `poem-covers/Gongbi_illustration_of_poem_Ti_2d1984a1.jpg` |
| s5a04 | 己亥杂诗 | 五年级上册 | 「万马齐暗究可哀」应为「万马齐喑究可哀」 | `poem-covers/Chinese_style_landscape_illustra…_19c231c6.jpg` |
| s5a05 | 游子吟 | 五年级上册 | 「慈母握丝」应为「慈母手中线」，「游子身衣」应为「游子身上衣」，缺「意恐迟迟归」，「谁说寸草心」应为「谁言寸草心」 | `poem-covers/Mother_sewing_clothes_for_son_12e6261b.jpg` |
| s5a10 | 观书有感（其一） | 五年级上册 | 「半亩方塘一镜开」应为「一鉴开」，「问渠何得如许清」应为「问渠那得清如许」 | `poem-covers/Gongbi_illustration_of_Chinese_poem_8a860ef5.jpg` |
| s5b02 | 稚子弄冰 | 五年级下册 | 「彩丝串取当银钲」应为「彩丝穿取当银钲」 | `poem-covers/Child_holding_ice_plate_7b882a0f.jpg` |
| s5b03 | 村晚 | 五年级下册 | 「短笛无腔随口吹」应为「短笛无腔信口吹」 | `poem-covers/Shepherd_boy_riding_ox_playing_9f3e9289.jpg` |
| s5b04 | 游子吟 | 五年级下册 | 同 s5a05 | `poem-covers/Mother_sewing_clothes_for_son_12e6261b.jpg` |
| s5b06 | 从军行 | 五年级下册 | 「不破楼兰终不回」应为「不破楼兰终不还」 | `poem-covers/Soldiers_at_desert_fortress_Yumen_d42db072.jpg` |
| s5b07 | 秋夜将晓出篱门迎凉有感 | 五年级下册 | 「南望王师又一年」写了两遍 | `poem-covers/Chinese_style_illustration_of_poem_804d4d2b.jpg` |
| s5b08 | 闻官军收河南河北 | 五年级下册 | 第2、3句各重复一次，句子顺序乱（应为：剑外、初闻、却看、漫卷、白日、青春、即从、便下） | `poem-covers/Poet_celebrating_victory_with_fa…_865c9666.jpg` |
| s5b11 | 乡村四月 | 五年级下册 | 「才完蚕桑又插田」应为「才了蚕桑又插田」 | `poem-covers/Farmers_planting_rice_in_April_4a8e967f.jpg` |
| s6a03 | 西江月·夜行黄沙道中 | 六年级上册 | 句子重复，漏「丰」「个」；「听听蛙声一群」应为「听取蛙声一片」，「两三滴雨前山前」应为「两三点雨山前」，「旧时茅店村边」应为「旧时茅店社林边」 | `poem-covers/Chinese_style_illustration_of_poem_a8c08471.jpg` |
| s6a04 | 江畔独步寻花（其五） | 六年级上册 | 「爱爱深红爱浅红」应为「可爱深红爱浅红」 | `poem-covers/Peach_blossoms_along_riverbank_f1da8958.jpg` |
| s6a09 | 浪淘沙（其一） | 六年级上册 | 「浪淘风拔自天涯」应为「浪淘风簸自天涯」，「今直上银河去」应为「如今直上银河去」，「同到牵牛织女的家」应为「同到牵牛织女家」 | `poem-covers/Yellow_River_flowing_to_Milky_47e9691b.jpg` |
| s6a11 | 书湖阴先生壁 | 六年级上册 | 「花木成蹊手自栽」应为「花木成畦手自栽」 | `poem-covers/Chinese_illustration_of_thatched…_85821599.jpg` |
| s6b01 | 寒食 | 六年级下册 | 作者「韩翔」应为「韩翃」 | `poem-covers/Gongbi_illustration_of_Han_Shi_bd82c44f.jpg` |
| s6b02 | 迢迢牵牛星 | 六年级下册 | 「泣涕落如雨」应为「泣涕零如雨」，「相离复几许」应为「相去复几许」，「盈盈一水隔」应为「盈盈一水间」，「脉脉不得言」应为「脉脉不得语」；署名应为「佚名」 | `poem-covers/Maiden_weaving_silk_illustration_0784f93c.jpg` |
| s6b04 | 长歌行 | 六年级下册 | 「百川东流海」应为「百川东到海」 | `poem-covers/Chinese_illustration_for_Chang_G…_1c1d436c.jpg` |

## 二、不算错的小问题（16 首，可改可不改）

主要是没写朝代作者、用了繁体，或者繁简混用。

| 编号 | 诗 | 在哪 | 问题 | 现在用的原图 |
|---|---|---|---|---|
| s1a03 | 悯农（其二） | 一年级上册 | 题目没写「其二」，没写朝代作者 | `poem-covers/Farmer_working_in_grain_field_d30ae968.jpg` |
| s1a04 | 江南 | 一年级上册 | 没写朝代作者 | `poem-covers/Fish_swimming_in_lotus_pond_cfe047aa.jpg` |
| s1b04 | 静夜思 | 一年级下册 | 没写朝代作者 | `poem-covers/Poet_looking_at_full_moon_9b708cf8.jpg` |
| s2a01 | 梅花 | 二年级上册 | 没写朝代作者 | `poem-covers/Red_plum_blossoms_in_snow_b901332c.jpg` |
| s2a03 | 登鹳雀楼 | 二年级上册 | 没写朝代作者 | `poem-covers/Ancient_tower_overlooking_Yellow…_6c7faa8e.jpg` |
| s2a07 | 夜宿山寺 | 二年级上册 | 繁简混用 | `poem-covers/Mountain_temple_pavilion_at_night_d699a10a.jpg` |
| s2b03 | 赋得古原草送别（节选） | 二年级下册 | 题目没写「（节选）」 | `poem-covers/Chinese_fine_art_grass_illustration_a806728a.jpg` |
| s4a09 | 夏日绝句 | 四年级上册 | 左边有一行小英文 | `poem-covers/Xiang_Yu_standing_by_river_323dfa35.jpg` |
| s4b01 | 四时田园杂兴（其二十五） | 四年级下册 | 繁简混用 | `poem-covers/Chinese_illustration_of_poem_plu…_2211f47c.jpg` |
| s5b05 | 鸟鸣涧 | 五年级下册 | 繁简混用 | `poem-covers/Chinese_illustration_of_spring_m…_ced17a32.jpg` |
| s6a08 | 过故人庄 | 六年级上册 | 全是繁体；「具鸡黍」的「黍」像「泰」，要在原图上确认 | `poem-covers/Scholar_drinking_wine_in_village_1f02e538.jpg` |
| s6b05 | 马诗 | 六年级下册 | 繁体 | `poem-covers/Horse_galloping_in_desert_sand_a224134a.jpg` |
| s6b14 | 游园不值 | 六年级下册 | 繁简混用 | `poem-covers/Red_apricot_blossom_over_wall_efceea9d.jpg` |
| k1a01 | 回乡偶书 | 考级一级 | 繁体 | `poem-covers/Elderly_scholar_talking_with_chi…_d504d34f.jpg` |
| k1a02 | 七绝·呈父亲 | 考级一级 | 「學」用了繁体 | `poem-covers/Scholar_leaving_rural_hometown_v…_be65c5bf.jpg` |
| k6a01 | 赋得古原草送别 | 考级六级 | 封面只写了前四句 | `poem-covers/Chinese_fine_art_grass_illustration_a806728a.jpg` |

## 三、还没有封面（8 首）

都是考级里课本没有、单独补的诗。列表上先显示一块写着题目的底色。

| 编号 | 诗 | 作者 | 在哪 |
|---|---|---|---|
| k2a01 | 七古·咏蛙 | 毛泽东 | 考级二级 |
| k3a01 | 古朗月行（节选） | 李白 | 考级三级 |
| k3a02 | 采桑子·重阳 | 毛泽东 | 考级三级 |
| k4a01 | 七绝·为女民兵题照 | 毛泽东 | 考级四级 |
| k5a01 | 如梦令 | 李清照 | 考级五级 |
| k5a02 | 七绝·莫干山 | 毛泽东 | 考级五级 |
| k6a02 | 如梦令 | 李清照 | 考级六级 |
| k6a03 | 七律·登庐山 | 毛泽东 | 考级六级 |
