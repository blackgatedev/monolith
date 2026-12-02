// Compact emoji shortcode table (GitHub/Slack-style names). "name:emoji" pairs, aliases with "|".
const RAW = `smile:😄 grin:😁 joy:😂 rofl:🤣 smiley:😃 laughing|satisfied:😆 sweat_smile:😅 wink:😉 blush:😊 innocent:😇
slightly_smiling_face:🙂 upside_down_face:🙃 heart_eyes:😍 star_struck:🤩 kissing_heart:😘 yum:😋 stuck_out_tongue:😛
stuck_out_tongue_winking_eye:😜 zany_face:🤪 money_mouth_face:🤑 hugs:🤗 hand_over_mouth:🤭 shushing_face:🤫 thinking:🤔
zipper_mouth_face:🤐 raised_eyebrow:🤨 neutral_face:😐 expressionless:😑 no_mouth:😶 smirk:😏 unamused:😒 roll_eyes:🙄
grimacing:😬 relieved:😌 pensive:😔 sleepy:😪 sleeping:😴 mask:😷 face_with_thermometer:🤒 nauseated_face:🤢 sneezing_face:🤧
hot_face:🥵 cold_face:🥶 woozy_face:🥴 dizzy_face:😵 exploding_head:🤯 cowboy_hat_face:🤠 partying_face:🥳 sunglasses:😎
nerd_face:🤓 monocle_face:🧐 confused:😕 worried:😟 slightly_frowning_face:🙁 open_mouth:😮 hushed:😯 astonished:😲 flushed:😳
pleading_face:🥺 fearful:😨 cold_sweat:😰 cry:😢 sob:😭 scream:😱 confounded:😖 persevere:😣 disappointed:😞 sweat:😓 weary:😩
tired_face:😫 yawning_face:🥱 triumph:😤 rage:😡 angry:😠 cursing_face:🤬 smiling_imp:😈 skull:💀 poop|hankey:💩 clown_face:🤡
ghost:👻 alien:👽 robot:🤖 see_no_evil:🙈 hear_no_evil:🙉 speak_no_evil:🙊 wave:👋 raised_hand:✋ ok_hand:👌 pinched_fingers:🤌
v:✌️ crossed_fingers:🤞 love_you_gesture:🤟 metal:🤘 call_me_hand:🤙 point_left:👈 point_right:👉 point_up:☝️ point_down:👇
thumbsup|+1:👍 thumbsdown|-1:👎 fist:✊ punch:👊 clap:👏 raised_hands:🙌 open_hands:👐 palms_up_together:🤲 handshake:🤝 pray:🙏
writing_hand:✍️ muscle:💪 brain:🧠 eyes:👀 eye:👁️ tongue:👅 lips:👄 baby:👶 person:🧑 man:👨 woman:👩 older_person:🧓
technologist:🧑‍💻 artist:🧑‍🎨 scientist:🧑‍🔬 teacher:🧑‍🏫 detective:🕵️ ninja:🥷 superhero:🦸 mage:🧙 zombie:🧟 runner|running:🏃
dancer:💃 people_hugging:🫂 heart:❤️ orange_heart:🧡 yellow_heart:💛 green_heart:💚 blue_heart:💙 purple_heart:💜 black_heart:🖤
white_heart:🤍 broken_heart:💔 two_hearts:💕 sparkling_heart:💖 heartpulse:💗 heartbeat:💓 fire:🔥 sparkles:✨ star:⭐ star2:🌟
dizzy:💫 boom|collision:💥 zap:⚡ snowflake:❄️ rainbow:🌈 sunny:☀️ cloud:☁️ umbrella:☔ droplet:💧 ocean:🌊 earth_americas:🌎
globe_with_meridians:🌐 crescent_moon:🌙 full_moon:🌕 new_moon:🌑 sun_with_face:🌞 comet:☄️ milky_way:🌌 dog:🐶 cat:🐱 mouse:🐭
fox_face:🦊 bear:🐻 panda_face:🐼 koala:🐨 tiger:🐯 lion:🦁 cow:🐮 pig:🐷 frog:🐸 monkey:🐵 chicken:🐔 penguin:🐧 bird:🐦
owl:🦉 eagle:🦅 unicorn:🦄 bee:🐝 bug:🐛 butterfly:🦋 snail:🐌 turtle:🐢 snake:🐍 octopus:🐙 whale:🐳 dolphin:🐬 fish:🐟
shark:🦈 crab:🦀 dragon:🐉 t-rex:🦖 cactus:🌵 christmas_tree:🎄 evergreen_tree:🌲 deciduous_tree:🌳 palm_tree:🌴 seedling:🌱
herb:🌿 four_leaf_clover:🍀 maple_leaf:🍁 fallen_leaf:🍂 mushroom:🍄 tulip:🌷 rose:🌹 sunflower:🌻 cherry_blossom:🌸 bouquet:💐
apple:🍎 green_apple:🍏 pear:🍐 tangerine:🍊 lemon:🍋 banana:🍌 watermelon:🍉 grapes:🍇 strawberry:🍓 cherries:🍒 peach:🍑
mango:🥭 pineapple:🍍 coconut:🥥 kiwi_fruit:🥝 tomato:🍅 avocado:🥑 eggplant:🍆 carrot:🥕 corn:🌽 hot_pepper:🌶️ broccoli:🥦
bread:🍞 croissant:🥐 cheese:🧀 egg:🥚 bacon:🥓 pancakes:🥞 hamburger:🍔 fries:🍟 pizza:🍕 hotdog:🌭 sandwich:🥪 taco:🌮
burrito:🌯 ramen:🍜 spaghetti:🍝 sushi:🍣 bento:🍱 curry:🍛 rice:🍚 dumpling:🥟 icecream:🍦 doughnut:🍩 cookie:🍪 cake:🍰
birthday:🎂 cupcake:🧁 chocolate_bar:🍫 candy:🍬 lollipop:🍭 popcorn:🍿 coffee:☕ tea:🍵 beer:🍺 beers:🍻 wine_glass:🍷
cocktail:🍸 tropical_drink:🍹 champagne:🍾 clinking_glasses:🥂 milk_glass:🥛 cup_with_straw:🥤 soccer:⚽ basketball:🏀
football:🏈 baseball:⚾ tennis:🎾 volleyball:🏐 ping_pong:🏓 badminton:🏸 golf:⛳ trophy:🏆 medal_sports:🏅 1st_place_medal:🥇
2nd_place_medal:🥈 3rd_place_medal:🥉 dart:🎯 bowling:🎳 video_game:🎮 joystick:🕹️ game_die:🎲 jigsaw:🧩 chess_pawn:♟️
art:🎨 performing_arts:🎭 microphone:🎤 headphones:🎧 musical_note:🎵 notes:🎶 guitar:🎸 piano|musical_keyboard:🎹 drum:🥁
movie_camera:🎥 clapper:🎬 tv:📺 camera:📷 camera_flash:📸 car:🚗 taxi:🚕 bus:🚌 racing_car:🏎️ police_car:🚓 ambulance:🚑
fire_engine:🚒 truck:🚚 bike:🚲 motorcycle:🏍️ train:🚆 metro:🚇 airplane:✈️ rocket:🚀 flying_saucer:🛸 helicopter:🚁
sailboat:⛵ ship:🚢 anchor:⚓ construction:🚧 fuel_pump:⛽ world_map:🗺️ mountain:⛰️ volcano:🌋 camping:🏕️ beach_umbrella:🏖️
desert:🏜️ house:🏠 office:🏢 hospital:🏥 bank:🏦 hotel:🏨 school:🏫 factory:🏭 castle:🏰 tokyo_tower:🗼 statue_of_liberty:🗽
watch:⌚ iphone:📱 computer:💻 keyboard:⌨️ desktop_computer:🖥️ printer:🖨️ computer_mouse:🖱️ cd:💿 floppy_disk:💾 battery:🔋
electric_plug:🔌 bulb:💡 flashlight:🔦 candle:🕯️ money_with_wings:💸 dollar:💵 euro:💶 moneybag:💰 credit_card:💳 gem:💎
balance_scale:⚖️ wrench:🔧 hammer:🔨 hammer_and_wrench:🛠️ gear:⚙️ nut_and_bolt:🔩 toolbox:🧰 magnet:🧲 alembic:⚗️
test_tube:🧪 dna:🧬 microscope:🔬 telescope:🔭 satellite:📡 syringe:💉 pill:💊 door:🚪 bed:🛏️ couch_and_lamp:🛋️ toilet:🚽
shower:🚿 bathtub:🛁 key:🔑 old_key:🗝️ lock:🔒 unlock:🔓 shield:🛡️ dagger:🗡️ crossed_swords:⚔️ bow_and_arrow:🏹 gift:🎁
balloon:🎈 tada:🎉 confetti_ball:🎊 ribbon:🎀 envelope:✉️ email|e-mail:📧 incoming_envelope:📨 inbox_tray:📥 outbox_tray:📤
package:📦 label:🏷️ mailbox:📫 scroll:📜 page_facing_up:📄 bookmark_tabs:📑 bar_chart:📊 chart_with_upwards_trend:📈
chart_with_downwards_trend:📉 spiral_notepad:🗒️ calendar:📆 date:📅 card_index:📇 clipboard:📋 file_folder:📁
open_file_folder:📂 card_file_box:🗃️ file_cabinet:🗄️ wastebasket:🗑️ newspaper:📰 notebook:📓 ledger:📒 books:📚
book|open_book:📖 bookmark:🔖 link:🔗 paperclip:📎 straight_ruler:📏 triangular_ruler:📐 scissors:✂️ pushpin:📌
round_pushpin:📍 pen:🖊️ fountain_pen:🖋️ paintbrush:🖌️ crayon:🖍️ memo|pencil:📝 pencil2:✏️ mag:🔍 mag_right:🔎
hourglass:⌛ hourglass_flowing_sand:⏳ alarm_clock:⏰ stopwatch:⏱️ timer_clock:⏲️ mantelpiece_clock:🕰️ bell:🔔 no_bell:🔕
loudspeaker:📢 mega:📣 speech_balloon:💬 thought_balloon:💭 zzz:💤 white_check_mark:✅ heavy_check_mark:✔️ ballot_box_with_check:☑️
x:❌ negative_squared_cross_mark:❎ heavy_plus_sign:➕ heavy_minus_sign:➖ heavy_multiplication_x:✖️ heavy_division_sign:➗
question:❓ grey_question:❔ exclamation:❗ grey_exclamation:❕ bangbang:‼️ interrobang:⁉️ warning:⚠️ no_entry:⛔
no_entry_sign:🚫 stop_sign:🛑 100:💯 recycle:♻️ infinity:♾️ copyright:©️ registered:®️ tm:™️ arrow_right:➡️ arrow_left:⬅️
arrow_up:⬆️ arrow_down:⬇️ arrows_counterclockwise:🔄 back:🔙 soon:🔜 top:🔝 new:🆕 free:🆓 up:🆙 cool:🆒 ok:🆗 sos:🆘
red_circle:🔴 orange_circle:🟠 yellow_circle:🟡 green_circle:🟢 large_blue_circle:🔵 purple_circle:🟣 black_circle:⚫
white_circle:⚪ red_square:🟥 green_square:🟩 blue_square:🟦 black_large_square:⬛ white_large_square:⬜ small_red_triangle:🔺
diamond_shape_with_a_dot_inside:💠 checkered_flag:🏁 triangular_flag_on_post:🚩 crossed_flags:🎌 black_flag:🏴 white_flag:🏳️
rainbow_flag:🏳️‍🌈 pirate_flag:🏴‍☠️ hourglass_done:⌛ seedling_growth:🌱 moon:🌔 thermometer:🌡️ tornado:🌪️ fog:🌫️ wind_face:🌬️
crystal_ball:🔮 magic_wand:🪄 nazar_amulet:🧿 teddy_bear:🧸 kite:🪁 yo_yo:🪀 boomerang:🪃 compass:🧭 brick:🧱 rock:🪨 wood:🪵
hut:🛖 placard:🪧 ladder:🪜 mirror:🪞 window:🪟 plunger:🪠 bucket:🪣 toothbrush:🪥 headstone:🪦 coin:🪙 screwdriver:🪛
saw:🪚 hook:🪝 feather:🪶 bubble_tea:🧋 thinking_face:🤔 salute:🫡 melting_face:🫠 face_holding_back_tears:🥹 heart_hands:🫶`;

export interface EmojiEntry { name: string; aliases: string[]; emoji: string }

export const EMOJI: EmojiEntry[] = RAW.split(/\s+/).filter(Boolean).map((tok) => {
  const i = tok.lastIndexOf(':');
  const names = tok.slice(0, i).split('|');
  return { name: names[0]!, aliases: names.slice(1), emoji: tok.slice(i + 1) };
});

const BY_NAME = new Map<string, string>();
for (const e of EMOJI) for (const n of [e.name, ...e.aliases]) if (!BY_NAME.has(n)) BY_NAME.set(n, e.emoji);

export function emojiByName(name: string): string | undefined { return BY_NAME.get(name.toLowerCase()); }

export function searchEmoji(q: string, limit = 8): EmojiEntry[] {
  const s = q.toLowerCase();
  if (!s) return EMOJI.slice(0, limit);
  const starts: EmojiEntry[] = [], contains: EmojiEntry[] = [];
  for (const e of EMOJI) {
    const names = [e.name, ...e.aliases];
    if (names.some((n) => n.startsWith(s))) starts.push(e);
    else if (names.some((n) => n.includes(s))) contains.push(e);
    if (starts.length >= limit) break;
  }
  return [...starts, ...contains].slice(0, limit);
}
