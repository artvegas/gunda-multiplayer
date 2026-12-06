'use strict';

/**
 * 105 distinct NYC Druski-style murder stories & 105 distinct Medic-save stories.
 * Strict rules:
 * - Placeholder `{name}` is substituted with the target player's name at runtime.
 * - Zero spoilers for weapons, weapon classes, hair colors, eye colors, or facial hair.
 * - Tracked via shuffled non-repeating decks so players hear fresh lines across rounds/games.
 * - Every kill story carries an explicit `{ anim, beat, text }` choreography spec so Beats 1-2
 *   act out the player's actual pre-kill actions, held objects, and interactive room props before
 *   the Mafia ambush in Beat 3.
 */

const KILL_STORY_ENTRIES = [
    { anim: 'stairs_ambush',     beat: { room: 'stairwell', pose: 'walk', held: 'cheese', fixture: 'pantry_door', fx: 'door_open', bubble: '🧀 shredded cheese?' }, text: "Yo {name} walked downstairs in silk pajamas thinking shit was sweet, opened the pantry for shredded cheese, and got folded like a laundromat sheet!" },
    { anim: 'freeze_out',        beat: { room: 'porch', pose: 'walk', held: 'none', fixture: 'screen_door', fx: 'door_slam', bubble: 'WHO THERE?!' }, text: "Deadass {name} heard one weird creek on the porch, went outside barefoot talking tough like a superhero, and got deleted before the screen door slammed shut!" },
    { anim: 'tech_distracted',   beat: { room: 'hallway', pose: 'selfie', held: 'phone', fixture: 'mirror_selfie', fx: 'flash', bubble: '📸 *FLASH*' }, text: "Nah bruh, {name} tried to take a 2 AM thirst trap by the hallway mirror and walked straight into a damn ambush — phone still recording the ceiling!" },
    { anim: 'trap_bonk',         beat: { room: 'hallway', pose: 'walk', held: 'none', fixture: 'bath_door', fx: 'none', bubble: 'Nobody crazy enough!' }, text: "{name} really left the bedroom talking loud like 'nobody in here crazy enough to touch me' — two seconds later we heard one loud thud and silence!" },
    { anim: 'breaker_blackout',  beat: { room: 'kitchen', pose: 'stand', held: 'none', fixture: 'microwave', fx: 'blackout', bubble: '🍝 0:24...' }, text: "Bro {name} was halfway through microwaving leftover chicken parm when somebody cut the kitchen breaker, snatched they soul, and left the plate spinning!" },
    { anim: 'freeze_out',        beat: { room: 'driveway', pose: 'walk', held: 'phone', fixture: 'car_honda', fx: 'hazards', bubble: '🔌 aux cord?' }, text: "Hold up, {name} went out to the driveway to grab an aux cord outta the Honda and got packed straight outta the zip code before unlocking the doors!" },
    { anim: 'freeze_out',        beat: { room: 'porch', pose: 'tiptoe', held: 'none', fixture: 'hot_tub', fx: 'wobble', bubble: '💨 *TRIP!*' }, text: "Word is bond, {name} thought they was slick sneaking toward the hot tub in fresh Timbs — tripped on a pool noodle and got clipped right beside the towels!" },
    { anim: 'kitchen_snack',     beat: { room: 'basement', pose: 'stand', held: 'icecream', fixture: 'fridge', fx: 'spill', bubble: '🍨 *CLANK!*' }, text: "Shit is tragic! {name} went rooting around the basement freezer for Haagen-Dazs, dropped the scoop, and never made it back up the damn stairs!" },
    { anim: 'trap_bonk',         beat: { room: 'living', pose: 'stand', held: 'coffee', fixture: 'screen_door', fx: 'spill', bubble: '🧊 Easy W!' }, text: "{name} stood by the sliding glass door flexing about winning Round {round} and got ambushed so fast their iced coffee didn't even hit the rug yet!" },
    { anim: 'slip_fall',         beat: { room: 'hallway', pose: 'slip', held: 'flashlight', fixture: 'ice_walkway', fx: 'wobble', bubble: '💫 *WHOOA!*' }, text: "Ain't no way {name} tried to play detective in socks on polished oak — slid fifteen feet like an ice skater straight into the worst mistake of they life!" },
    { anim: 'stairs_ambush',     beat: { room: 'stairwell', pose: 'peek_stair', held: 'none', fixture: 'stair_bannister', fx: 'none', bubble: 'Who left the AC on?!' }, text: "Bro {name} leaned out the stairwell yelling 'who left the AC on?' and somebody yelled back 'night night bitch!' right before lights out!" },
    { anim: 'door_closet',       beat: { room: 'mudroom', pose: 'walk', held: 'none', fixture: 'coat_hooks', fx: 'none', bubble: '🧤 mittens?' }, text: "{name} walked into the mudroom looking for dry mittens, bumped a shadowy coat rack that turned out to be a whole problem, and checked out early!" },
    { anim: 'freeze_out',        beat: { room: 'porch', pose: 'stand', held: 'tongs', fixture: 'grill', fx: 'none', bubble: '🌭 *SIZZLE*' }, text: "Yo what the hell was {name} doing grilling glizzies on the back balcony at 1 AM?! Left two half-toasted buns and disappeared clean outta the roster!" },
    { anim: 'door_closet',       beat: { room: 'hallway', pose: 'walk', held: 'phone', fixture: 'wardrobe', fx: 'door_slam', bubble: '🔋 1%...' }, text: "Man {name} tried to duck into the linen closet to charge a dead iPhone and somebody locked them inside with bad intentions — pure chaos!" },
    { anim: 'wildlife_chaos',    beat: { room: 'driveway', pose: 'walk', held: 'none', fixture: 'raccoon_cans', fx: 'squeak', bubble: 'HEY! SCAT!' }, text: "Coulda Been NYC gotta cancel the lease! {name} went to yell at raccoons by the trash cans and got rolled up tighter than a bodega chopped cheese!" },
    { anim: 'spotlight_exposed', beat: { room: 'sunroom', pose: 'walk', held: 'none', fixture: 'sunroom', fx: 'sing', bubble: '🎶 *WHISTLING*' }, text: "Deadass {name} stepped into the sunroom whistling a Drake hook like this a music video and got clipped right on the beat drop!" },
    { anim: 'folded_couch',      beat: { room: 'living', pose: 'parkour', held: 'none', fixture: 'sofa_parkour', fx: 'cramp', bubble: '⚡ *CRAMP!*' }, text: "Bruh {name} tried to parkour over the sectional sofa running from a creaky floorboard, caught a cramp mid-air, and got finished before hitting the cushions!" },
    { anim: 'spotlight_exposed', beat: { room: 'mudroom', pose: 'stand', held: 'phone', fixture: 'wardrobe', fx: 'sneeze', bubble: '🤧 ACHOO!!' }, text: "{name} went digging in the coat closet for a phone charger, sneezed at the worst possible second, and got written straight outta the cabin credits!" },
    { anim: 'door_closet',       beat: { room: 'bathroom', pose: 'stand_behind', held: 'none', fixture: 'shower_curtain', fx: 'flash', bubble: '🚿 *SILHOUETTE*' }, text: "Hold on, {name} really thought hiding behind a sheer shower curtain was stealth mode?! Whole silhouette lit up like a bodega sign — rookie ass exit!" },
    { anim: 'kitchen_snack',     beat: { room: 'kitchen', pose: 'stand', held: 'tupperware', fixture: 'dishwasher', fx: 'none', bubble: '🍱 leftovers' }, text: "Yo {name} went downstairs to put leftovers in Tupperware like a responsible adult and got ambushed beside the damn dishwasher!" },
    { anim: 'kitchen_snack',     beat: { room: 'hallway', pose: 'walk', held: 'chips', fixture: 'dining_table', fx: 'squeak', bubble: '🥔 *CRUNCH!!*' }, text: "Not {name} walking through the pitch-black foyer eating loud ass Kettle Chips like nobody could hear crunching from three floors up!" },
    { anim: 'tech_distracted',   beat: { room: 'porch', pose: 'selfie', held: 'phone', fixture: 'screen_door', fx: 'flash', bubble: '📱 Hello?!' }, text: "Bro {name} stepped onto the fire escape for fresh air talking spicy on FaceTime and dropped mid-sentence — friend still screaming 'hello?!' on the screen!" },
    { anim: 'breaker_blackout',  beat: { room: 'basement', pose: 'stand', held: 'flashlight', fixture: 'breaker', fx: 'sparks', bubble: '🔦 *BZZT!*' }, text: "Nah shit went sideways quick: {name} tried to inspect the circuit box with a weak phone flashlight and got clapped before finding the switch!" },
    { anim: 'folded_couch',      beat: { room: 'garage', pose: 'walk', held: 'bottle', fixture: 'folding_chairs', fx: 'chair_slide', bubble: '🪑 *CRASH!*' }, text: "{name} went hunting for bottled water in the garage, knocked over three folding chairs, and got folded right alongside them — messy as hell!" },
    { anim: 'freeze_out',        beat: { room: 'porch', pose: 'sit', held: 'none', fixture: 'porch_stoop', fx: 'none', bubble: '👟 *tying laces*' }, text: "Yo {name} sat on the front stoop tying loose Jordans for five straight minutes in total darkness and paid the ultimate tax for stunting outside!" },
    { anim: 'kitchen_snack',     beat: { room: 'kitchen', pose: 'sprint', held: 'plate', fixture: 'snack_table', fx: 'none', bubble: '🥓 BACON?!' }, text: "Somebody told {name} there was bacon in the break room — boy ran in with zero backup and got cooked instead of breakfast!" },
    { anim: 'stairs_ambush',     beat: { room: 'stairwell', pose: 'selfie', held: 'phone', fixture: 'stair_top', fx: 'none', bubble: '🏈 fantasy stats' }, text: "Bro {name} paused to check fantasy football stats at the top of the stairs and somebody punted them clean outta the league in Round {round}!" },
    { anim: 'trap_bonk',         beat: { room: 'sauna', pose: 'walk', held: 'towel', fixture: 'radiator', fx: 'wobble', bubble: '💨 brick in here' }, text: "{name} wandered down to the sauna talking 'man it's brick in here' and walked into a steamed-up nightmare — didn't even get a towel off!" },
    { anim: 'wildlife_chaos',    beat: { room: 'living', pose: 'tiptoe', held: 'none', fixture: 'squeaky_toy', fx: 'squeak', bubble: '🦴 SQUEAK!!' }, text: "Man {name} tried to sneak up behind the sofa like Solid Snake, stepped directly on a squeaky dog toy, and knew immediately it was wraps!" },
    { anim: 'door_closet',       beat: { room: 'mudroom', pose: 'stand', held: 'none', fixture: 'coat_hooks', fx: 'none', bubble: 'Ayo chill it’s me!' }, text: "Deadass {name} heard footsteps in the mudroom, yelled 'ayo chill it's me!', and the shadow said 'exactly who I wanted' — cold blooded!" },
    { anim: 'stairs_ambush',     beat: { room: 'stairwell', pose: 'sprint', held: 'none', fixture: 'stair_top', fx: 'wobble', bubble: '💫 *SLIP!*' }, text: "{name} tried to sprint up the spiral staircase in fuzzy house slippers, lost traction on step four, and took an unforgettable comedy L!" },
    { anim: 'spotlight_exposed', beat: { room: 'kitchen', pose: 'stand', held: 'chips', fixture: 'snack_table', fx: 'sing', bubble: 'Doritos debate!' }, text: "Yo {name} stopped by the snack table to debate Doritos flavors out loud in the dark and got eliminated strictly for talking too much!" },
    { anim: 'tech_distracted',   beat: { room: 'basement', pose: 'selfie', held: 'phone', fixture: 'ring_light', fx: 'flash', bubble: '⭕ *TIKTOK LIVE*' }, text: "Not {name} bringing a damn ring light to the cellar to record a TikTok story — lit themselves up for free and got wiped off the app!" },
    { anim: 'tech_distracted',   beat: { room: 'basement', pose: 'crouch', held: 'phone', fixture: 'router', fx: 'sparks', bubble: '📶 0 bars...' }, text: "Bro {name} went looking for the Wi-Fi router in the utility room because Netflix buffered — came back zero bars and zero pulse!" },
    { anim: 'freeze_out',        beat: { room: 'porch', pose: 'walk', held: 'none', fixture: 'porch_stoop', fx: 'none', bubble: '🥶 brisk outside' }, text: "{name} stepped outside in a shiesty and flip-flops thinking nobody recognized that crooked posture — got caught slippin in thirty seconds flat!" },
    { anim: 'kitchen_snack',     beat: { room: 'kitchen', pose: 'sit', held: 'wings', fixture: 'dining_table', fx: 'none', bubble: '🍗 lemon pepper' }, text: "Shit got spooky fast! {name} stayed behind in the dining room finishing somebody else's wings and caught a sudden exit right by the wet wipes!" },
    { anim: 'door_closet',       beat: { room: 'living', pose: 'stand', held: 'none', fixture: 'velvet_curtains', fx: 'curtain_tangle', bubble: '🎭 *TANGLED!*' }, text: "Man {name} tried to pull the heavy velvet curtains like a spy movie, got tangled up in the tassel rope, and folded themselves for the villain!" },
    { anim: 'trap_bonk',         beat: { room: 'gameroom', pose: 'stand', held: 'cards', fixture: 'pool_table', fx: 'none', bubble: '🃏 UNO!!' }, text: "{name} walked into the game room bragging nobody could beat them in Uno — didn't even get to draw two before catching a permanent skip card!" },
    { anim: 'freeze_out',        beat: { room: 'driveway', pose: 'walk', held: 'keys', fixture: 'car_altima', fx: 'hazards', bubble: '🚗 *BLINK BLINK*' }, text: "Yo {name} went outside to move a double-parked Altima at 3 AM and got sent straight to tow-yard heaven with the hazards still blinking!" },
    { anim: 'trap_bonk',         beat: { room: 'living', pose: 'crouch', held: 'none', fixture: 'fireplace', fx: 'none', bubble: '👂 whispering?' }, text: "Bruh {name} heard whispering by the fireplace, leaned in close to eavesdrop like a nosey auntie, and caught an instant eviction notice!" },
    { anim: 'kitchen_snack',     beat: { room: 'kitchen', pose: 'stand', held: 'none', fixture: 'fridge', fx: 'flash', bubble: '😇 *FRIDGE GLOW*' }, text: "Ain't no way {name} stood in front of a wide-open fridge basking in the light like an angel — easiest target in cabin history, damn!" },
    { anim: 'door_closet',       beat: { room: 'bathroom', pose: 'stand', held: 'knife', fixture: 'bath_door', fx: 'wobble', bubble: '🔪 *HANDLE TWISTS*' }, text: "{name} tried to lock the bathroom door with a broken butter knife latch, smirked thinking they was safe, and watched the handle twist right off!" },
    { anim: 'trap_bonk',         beat: { room: 'hallway', pose: 'stand', held: 'lint', fixture: 'coat_hooks', fx: 'none', bubble: '🧻 *roll roll*' }, text: "Word is bond, {name} paused halfway down the hall just to lint-roll a black hoodie and got checked outta the lobby before finishing one sleeve!" },
    { anim: 'tech_distracted',   beat: { room: 'living', pose: 'sit', held: 'headphones', fixture: 'sofa_parkour', fx: 'sing', bubble: '🎧 *MAX VOL*' }, text: "Bro {name} went to sleep with noise-canceling AirPods Max on max volume — missed five warning creaks and woke up on the scoreboard!" },
    { anim: 'freeze_out',        beat: { room: 'porch', pose: 'sprint', held: 'hat', fixture: 'grill', fx: 'wobble', bubble: '🧢 come back!' }, text: "{name} stepped out onto the wet deck chasing a rogue fitted cap in the wind and walked straight into bad company by the grill!" },
    { anim: 'tech_distracted',   beat: { room: 'kitchen', pose: 'selfie', held: 'phone', fixture: 'screen_door', fx: 'flash', bubble: '🔔 RIGHT BEHIND U' }, text: "Nah {name} tried to check the Ring doorbell camera from inside the kitchen, froze when the motion alert said 'right behind you,' and dropped!" },
    { anim: 'trap_bonk',         beat: { room: 'hallway', pose: 'tiptoe', held: 'mop', fixture: 'attic_hatch', fx: 'none', bubble: '🧹 *WHO UP THERE?*' }, text: "Yo {name} grabbed a mop handle to investigate a thump in the attic and learned real quick this ain't Home Alone, bro!" },
    { anim: 'breaker_blackout',  beat: { room: 'basement', pose: 'sit', held: 'phone', fixture: 'hamper', fx: 'blackout', bubble: '💡 *FLICKER*' }, text: "Deadass {name} sat on the laundry hamper scrolling memes while the hallway lights flickered — comedy timing stayed awful till the very end!" },
    { anim: 'kitchen_snack',     beat: { room: 'kitchen', pose: 'stand', held: 'bottle', fixture: 'dining_table', fx: 'none', bubble: '🧄 garlic powder' }, text: "{name} went sniffing around the spice cabinet for garlic powder at 2:15 AM and got seasoned straight out of the damn game!" },
    { anim: 'spotlight_exposed', beat: { room: 'porch', pose: 'sit', held: 'none', fixture: 'sofa_parkour', fx: 'snore', bubble: '💤 *SNORE!!*' }, text: "Man {name} tried to fake being asleep on the porch swing, snored loud as hell, blew their own cover, and got clocked instantly!" },
    { anim: 'tech_distracted',   beat: { room: 'sunroom', pose: 'walk', held: 'phone', fixture: 'sunroom', fx: 'flash', bubble: '💬 typing rant...' }, text: "Bro {name} stayed up arguing in the group chat while pacing the sunroom — dropped a two-paragraph rant and never hit send!" },
    { anim: 'door_closet',       beat: { room: 'hallway', pose: 'stand', held: 'none', fixture: 'attic_hatch', fx: 'door_open', bubble: '🪵 *KNOCK KNOCK*' }, text: "{name} opened the attic hatch after hearing knocking up top like a horror movie side character — bro you earned that early exit!" },
    { anim: 'freeze_out',        beat: { room: 'porch', pose: 'stand', held: 'lighter', fixture: 'porch_stoop', fx: 'blackout', bubble: '🔥 *flick flick*' }, text: "Yo {name} slipped out the side door for a sneaky smoke break in freezing rain and got extinguished quicker than the lighter!" },
    { anim: 'slip_fall',         beat: { room: 'gameroom', pose: 'slip', held: 'none', fixture: 'peloton', fx: 'wobble', bubble: '🚲 *TRIPPED!*' }, text: "Not {name} tripping over an unplugged Peloton in the pitch dark, cursing loud as shit, and handing over their exact coordinates!" },
    { anim: 'stairs_ambush',     beat: { room: 'stairwell', pose: 'stand', held: 'coffee', fixture: 'wine_cellar', fx: 'spill', bubble: '🍷 *SHATTER!*' }, text: "Hold up, {name} went into the wine cellar to act fancy reading vintage labels and left nothing behind but a cracked glass and bad memories!" },
    { anim: 'door_closet',       beat: { room: 'hallway', pose: 'crouch', held: 'none', fixture: 'wardrobe', fx: 'sneeze', bubble: '🤧 ACHOO!' }, text: "{name} tried to hide inside an empty wardrobe in Narnia mode, sneezed from all the dust, and got dragged out like luggage!" },
    { anim: 'spotlight_exposed', beat: { room: 'basement', pose: 'walk', held: 'none', fixture: 'sunroom', fx: 'sing', bubble: '🎤 OOOOH YEAH~' }, text: "Bro {name} walked down the basement hallway singing R&B ad-libs at full throat and caught a sudden remix to the chest!" },
    { anim: 'breaker_blackout',  beat: { room: 'hallway', pose: 'stand', held: 'none', fixture: 'hall_lamp', fx: 'blackout', bubble: '💡 *CLICK -> DARK*' }, text: "Shit is wicked! {name} went to turn off the hall lamp trying to save somebody else's electric bill and blacked out permanently!" },
    { anim: 'door_closet',       beat: { room: 'hallway', pose: 'tiptoe', held: 'none', fixture: 'bath_door', fx: 'door_open', bubble: '🪵 *CREAAAK*' }, text: "{name} tried to tiptoe past the creakiest plank in the cabin, hit the dead center squeak twice, and watched the door swing wide open!" },
    { anim: 'kitchen_snack',     beat: { room: 'kitchen', pose: 'stand', held: 'cheese', fixture: 'fridge', fx: 'none', bubble: '🧀 *munch munch*' }, text: "Deadass {name} got caught red-handed eating shredded cheddar straight outta the bag at midnight — eliminated on kitchen etiquette alone!" },
    { anim: 'stairs_ambush',     beat: { room: 'stairwell', pose: 'sprint', held: 'none', fixture: 'stair_top', fx: 'none', bubble: '💄 my chapstick!' }, text: "Yo {name} ran back upstairs for a forgotten chapstick in the dark and forgot rule number one of every scary movie: don't go back!" },
    { anim: 'wildlife_chaos',    beat: { room: 'porch', pose: 'crouch', held: 'none', fixture: 'raccoon_cans', fx: 'squeak', bubble: '🦝 pspsps lil bro' }, text: "Man {name} stopped to pet a stray raccoon by the porch stairs calling it 'lil bro' — turned around and met a much bigger problem!" },
    { anim: 'spotlight_exposed', beat: { room: 'living', pose: 'stand', held: 'none', fixture: 'piano', fx: 'door_slam', bubble: '🎹 I solved it!' }, text: "{name} was mid-monologue by the piano claiming they cracked the whole mystery when somebody closed the lid on their whole career!" },
    { anim: 'trap_bonk',         beat: { room: 'living', pose: 'crouch', held: 'none', fixture: 'fig_tree', fx: 'none', bubble: '🌿 stealth 100?' }, text: "Bruh {name} tried to crouch behind a tiny fiddle-leaf fig tree — three whole shoulders sticking out, worst stealth build in New York!" },
    { anim: 'spotlight_exposed', beat: { room: 'hallway', pose: 'walk', held: 'none', fixture: 'hall_lamp', fx: 'neon_shoes', bubble: '👟 *NEON GLOW*' }, text: "Ain't no way {name} wore bright neon glow-in-the-dark Yeezys into a blackout hallway — lit up like a runway straight to an early exit!" },
    { anim: 'freeze_out',        beat: { room: 'driveway', pose: 'walk', held: 'none', fixture: 'mailbox', fx: 'door_open', bubble: '📬 Amazon?' }, text: "{name} went out to the mailbox at 1 AM checking for Amazon packages and got marked 'delivered' straight out of Round {round}!" },
    { anim: 'kitchen_snack',     beat: { room: 'kitchen', pose: 'walk', held: 'icecream', fixture: 'pantry_door', fx: 'door_open', bubble: '🍨 ice cream?' }, text: "Bro {name} walked into the pantry holding a spoon ready for ice cream and got scooped out before the carton even thawed!" },
    { anim: 'door_closet',       beat: { room: 'mudroom', pose: 'crouch', held: 'none', fixture: 'coat_hooks', fx: 'none', bubble: '🥾 *lacing boots*' }, text: "Yo {name} stood by the coat hooks lacing up bootleg hiking boots for too long and took an express ticket off the roster!" },
    { anim: 'trap_bonk',         beat: { room: 'living', pose: 'stand', held: 'none', fixture: 'dining_table', fx: 'spill', bubble: '💬 Must be the wind' }, text: "Nah {name} heard glass clink in the den, said 'Must be the wind' out loud like an NPC, and immediately proved why NPCs never survive!" },
    { anim: 'slip_fall',         beat: { room: 'hallway', pose: 'walk', held: 'towel', fixture: 'wardrobe', fx: 'none', bubble: '🛏️ extra blanket' }, text: "{name} went looking for extra blankets in the guest wing, grabbed the wrong corner in the dark, and got tucked in forever!" },
    { anim: 'stairs_ambush',     beat: { room: 'stairwell', pose: 'peek_stair', held: 'none', fixture: 'stair_bannister', fx: 'wobble', bubble: '👀 *peeking over*' }, text: "Deadass {name} leaned over the bannister trying to spy on the living room and caught gravity plus foul play at the exact same moment!" },
    { anim: 'slip_fall',         beat: { room: 'porch', pose: 'sprint', held: 'none', fixture: 'screen_door', fx: 'door_slam', bubble: '💥 *SMACK!*' }, text: "Man {name} tried to sprint out the back gate but ran straight into a screen door they swore was open — cartoonish ass knockout!" },
    { anim: 'wildlife_chaos',    beat: { room: 'living', pose: 'stand', held: 'bottle', fixture: 'goldfish', fx: 'none', bubble: '🐠 *sprinkle*' }, text: "{name} went to feed the cabin goldfish at 2 AM like a sweetheart and got caught swimming with the wrong sharks!" },
    { anim: 'breaker_blackout',  beat: { room: 'living', pose: 'walk', held: 'none', fixture: 'bookcase', fx: 'blackout', bubble: '📚 *BONK!*' }, text: "Bro {name} tried to act brave shutting off all the lights themselves, panicked immediately, walked into a bookcase, and got swept!" },
    { anim: 'trap_bonk',         beat: { room: 'bathroom', pose: 'stand', held: 'bottle', fixture: 'bath_door', fx: 'squeak', bubble: '💊 *CAP STUCK!*' }, text: "Yo {name} spent two straight minutes struggling with a childproof Advil cap in the dark bath — noise gave away the whole spot!" },
    { anim: 'slip_fall',         beat: { room: 'walkway_ice', pose: 'slip', held: 'none', fixture: 'ice_walkway', fx: 'wobble', bubble: '🌀 *BLACK ICE!*' }, text: "{name} stepped out onto the frozen walkway in Crocs without sport mode engaged — spun out like a Prius on black ice and never recovered!" },
    { anim: 'door_closet',       beat: { room: 'mudroom', pose: 'stand', held: 'none', fixture: 'mirror_selfie', fx: 'none', bubble: '🪞 adjusting fit' }, text: "Shit escalated! {name} went to the mudroom mirror to adjust their durag tail in darkness and never noticed the shadow standing beside them!" },
    { anim: 'tech_distracted',   beat: { room: 'hallway', pose: 'stand', held: 'headphones', fixture: 'bath_door', fx: 'curtain_tangle', bubble: '🎧 *tangled wires*' }, text: "Not {name} pausing in the doorway to untangle wired headphones — zero survival instincts, got clipped while freeing the left earbud!" },
    { anim: 'kitchen_snack',     beat: { room: 'kitchen', pose: 'climb', held: 'chips', fixture: 'dining_table', fx: 'spill', bubble: '🍪 *SLIP!*' }, text: "{name} climbed onto the kitchen island to reach top-shelf Oreos, slipped on spilled cereal, and caught a savage ambush mid-fall!" },
    { anim: 'kitchen_snack',     beat: { room: 'kitchen', pose: 'stand', held: 'icecream', fixture: 'snack_table', fx: 'none', bubble: '🍲 soup still warm?' }, text: "Bro {name} went to check if the soup pot was still warm and ended up boiled cleanly out of the whole weekend!" },
    { anim: 'tech_distracted',   beat: { room: 'gameroom', pose: 'stand', held: 'none', fixture: 'arcade', fx: 'flash', bubble: '🕹️ WAKA WAKA' }, text: "Yo {name} hung around the arcade cabinet trying to beat the Pac-Man high score in the dark — got chomped before stage two!" },
    { anim: 'spotlight_exposed', beat: { room: 'sunroom', pose: 'stand', held: 'none', fixture: 'sunroom', fx: 'speech_crack', bubble: 'I AIN’T scARed!!' }, text: "Deadass {name} stepped into the sunroom yelling 'Come out pussy, I ain't scared!' — voice cracked on the last word and then silence!" },
    { anim: 'folded_couch',      beat: { room: 'gameroom', pose: 'slide_under', held: 'none', fixture: 'pool_table', fx: 'curtain_tangle', bubble: '🎱 *BELT SNAGGED!*' }, text: "{name} tried to slide under the pool table when they heard footsteps — belt buckle snagged on the felt and trapped them on sight!" },
    { anim: 'freeze_out',        beat: { room: 'lake_dock', pose: 'walk', held: 'none', fixture: 'dock', fx: 'none', bubble: '🌊 lake peaceful...' }, text: "Man {name} walked down to the dock talking 'man the lake peaceful tonight' and got turned into cabin lore before midnight!" },
    { anim: 'trap_bonk',         beat: { room: 'hallway', pose: 'stand', held: 'none', fixture: 'thermostat', fx: 'flash', bubble: '🌡️ 64° → 79°' }, text: "{name} stopped by the thermostat to turn the heat up to 79 — whole house woke up cold knowing somebody touched that dial and disappeared!" },
    { anim: 'spotlight_exposed', beat: { room: 'hallway', pose: 'walk', held: 'none', fixture: 'coat_hooks', fx: 'squeak', bubble: '👟 *SQUEAK SQUEAK*' }, text: "Bruh {name} walked around the loft in squeaky basketball sneakers — sounded like an NBA third quarter all the way into an ambush!" },
    { anim: 'trap_bonk',         beat: { room: 'basement', pose: 'crouch', held: 'none', fixture: 'dryer', fx: 'none', bubble: '🧦 matching sock?' }, text: "Yo {name} went down to the dryer looking for matching Nike socks and matched straight up with an early elimination instead!" },
    { anim: 'kitchen_snack',     beat: { room: 'hallway', pose: 'slip', held: 'ramen', fixture: 'dining_table', fx: 'spill', bubble: '🍜 *SPLASH!*' }, text: "Ain't no way {name} brought an open bowl of ramen into a pitch-black corridor — tripped, spilled broth everywhere, and got packed up!" },
    { anim: 'tech_distracted',   beat: { room: 'porch', pose: 'selfie', held: 'phone', fixture: 'porch_stoop', fx: 'flash', bubble: '⛈️ *THUNDER REC*' }, text: "{name} stood on the porch trying to record thunder audio for a beat tag and caught a nasty drop in Round {round}!" },
    { anim: 'folded_couch',      beat: { room: 'living', pose: 'crouch', held: 'none', fixture: 'recliner', fx: 'door_slam', bubble: '🛋️ AirPods back here?' }, text: "Nah bruh, {name} went checking behind the heavy recliner for lost AirPods and somebody folded the recliner right onto their plans!" },
    { anim: 'spotlight_exposed', beat: { room: 'bathroom', pose: 'walk', held: 'coffee', fixture: 'bath_door', fx: 'sing', bubble: '🪥 🎶 humming~' }, text: "Deadass {name} popped out the hallway bathroom humming loud after brushing their teeth — minty fresh exit, gone before dawn!" },
    { anim: 'door_closet',       beat: { room: 'hallway', pose: 'crouch', held: 'none', fixture: 'bedroom_chair', fx: 'chair_slide', bubble: '🪑 *SLIDES AWAY!*' }, text: "{name} tried to wedge a chair under the bedroom knob, placed it backwards on carpet, and watched it slide cleanly out the way!" },
    { anim: 'trap_bonk',         beat: { room: 'living', pose: 'tiptoe', held: 'bottle', fixture: 'bar_cart', fx: 'spill', bubble: '🍾 *CLINK!*' }, text: "Bro {name} crept down to the bar cart looking for leftover Henny, clinked two bottles together, and toasted goodbye to Round {round}!" },
    { anim: 'stairs_ambush',     beat: { room: 'stairwell', pose: 'stand', held: 'none', fixture: 'stair_bottom', fx: 'none', bubble: 'Is that somebody?' }, text: "Yo {name} saw a shadow move by the stairwell and stayed to ask 'Is that somebody?' instead of running — textbook blunder!" },
    { anim: 'freeze_out',        beat: { room: 'porch', pose: 'walk', held: 'candle', fixture: 'porch_stoop', fx: 'blackout', bubble: '🕯️ *PUFF!*' }, text: "{name} walked onto the side patio holding a scented candle like Ebenezer Scrooge and got blown out instantly!" },
    { anim: 'freeze_out',        beat: { room: 'driveway', pose: 'walk', held: 'phone', fixture: 'car_altima', fx: 'hazards', bubble: '🛵 Uber Eats?!' }, text: "Man {name} stepped outside thinking their Uber Eats driver finally pulled up — ain't nobody order this level of smoke at 2 AM!" },
    { anim: 'freeze_out',        beat: { room: 'living', pose: 'lean_out', held: 'none', fixture: 'window_stuck', fx: 'wobble', bubble: '🪟 *STUCK AT HIPS!*' }, text: "{name} tried to hop out a ground-floor window after hearing footsteps, got stuck halfway at the hips, and took a tragic exit!" },
    { anim: 'trap_bonk',         beat: { room: 'garage', pose: 'stand', held: 'hat', fixture: 'workbench', fx: 'none', bubble: '🔧 duct tape?' }, text: "Bro {name} went hunting around the garage workbench for duct tape to fix sunglasses and got wrapped up faster than FedEx!" },
    { anim: 'kitchen_snack',     beat: { room: 'kitchen', pose: 'stand', held: 'none', fixture: 'toaster', fx: 'toaster_pop', bubble: '🧇 *POP!*' }, text: "Yo {name} hovered by the toaster waiting on frozen waffles like a zombie at 3 AM — waffles popped up, {name} never did!" },
    { anim: 'breaker_blackout',  beat: { room: 'hallway', pose: 'reach_up', held: 'none', fixture: 'hall_bulb', fx: 'blackout', bubble: '💡 *UNSCREW*' }, text: "Shit went left! {name} stood right under a dead hallway bulb trying to unscrew it bare-handed and never saw who was on the landing!" },
    { anim: 'stairs_ambush',     beat: { room: 'stairwell', pose: 'selfie', held: 'phone', fixture: 'stair_bottom', fx: 'flash', bubble: '📱 lol word' }, text: "Deadass {name} paused at the bottom step to reply 'lol word' to a meme and took the hardest fade of the night!" },
    { anim: 'trap_bonk',         beat: { room: 'sunroom', pose: 'walk', held: 'none', fixture: 'bath_door', fx: 'none', bubble: '🔓 door unlocked!' }, text: "{name} walked into the conservatory flexing about sleeping with the door unlocked — pride came directly before the fall!" },
    { anim: 'kitchen_snack',     beat: { room: 'kitchen', pose: 'stand', held: 'chips', fixture: 'snack_table', fx: 'spill', bubble: '🏺 *CRASH!*' }, text: "Bruh {name} stopped by the snack jar, dropped the glass lid loud as hell, froze like a deer in headlights, and got swept clean!" },
    { anim: 'freeze_out',        beat: { room: 'rooftop', pose: 'stand', held: 'none', fixture: 'rooftop', fx: 'wobble', bubble: '❄️ clean coat tho' }, text: "{name} stayed out on the rooftop deck flexing their coat in freezing wind and got iced out before sunrise!" },
    { anim: 'freeze_out',        beat: { room: 'porch', pose: 'crouch', held: 'none', fixture: 'radiator', fx: 'wobble', bubble: '♨️ *CLANG!*' }, text: "Not {name} wandering down to check the front porch radiator at midnight — came down for heat and left frozen on the scoreboard!" }
];

const KILL_STORIES = KILL_STORY_ENTRIES.map(e => e.text);

const SAVE_STORIES = [
    "Nah son, {name} was half a second from getting folded like a pretzel, when the Medic kicked the hallway door off the hinges screaming 'NOT ON MY WATCH SHITHEAD!'",
    "Yo {name} caught a wild ambush by the pantry, and the Medic slid across the oak floor like prime D-Wade slamming the trauma kit dead in the doorway!",
    "Deadass {name} tripped on loose laces in the dark, and the Medic snatched them by the hoodie collar like club security tossing out bad vibes!",
    "Man {name} got cornered behind the couch with zero exits — until the Medic dropped down the stairwell swinging a heavy cooler and cleared the whole room!",
    "Bro {name} was literally dialing 911 with shaky thumbs when the Medic tackled the shadow straight through the drywall and pulled {name} out alive!",
    "Shit looked grim! {name} heard footsteps closing in by the kitchen island, and the Medic vaulted the granite counter like Spider-Man for the miracle save!",
    "Hold up — {name} walked straight into a setup on the back porch, only for the Medic to flick the floodlights on screaming 'BOZO ALERT!' and yank them inside!",
    "{name} got jumped reaching into the freezer for pizza rolls, and the Medic slammed the heavy freezer door right in the attacker's face — legendary clutch!",
    "Word is bond, {name} was two inches from an early coffin when the Medic hurled a cast-iron skillet across the room and dragged them to safety!",
    "Yo {name} slipped on spilled seltzer in the hallway, and the Medic scooped them up mid-fall like an NBA rebound and locked the steel deadbolt!",
    "Bruh {name} stepped onto the dark driveway alone, and the Medic laid on the SUV horn from twenty feet away — scared the attacker clear into the woods!",
    "Nah somebody had {name} dead to rights by the fireplace until the Medic sprayed a whole fire extinguisher into the dark and ghosted them outta there!",
    "{name} walked into a pitch-black basement ambush, and the Medic flipped the master breaker screaming 'SURPRISE MOTHERFUCKER!' right in time!",
    "Deadass {name} froze like a statue near the coat rack, and the Medic yanked them backwards through the pantry door before the shadow even swung!",
    "Bro {name} thought they was finished in the mudroom — then the Medic burst in wearing night-vision attitude and patched every scratch on sight!",
    "Ain't no way! {name} got cornered beside the hot tub, and the Medic cannonballed straight between them causing a five-foot wave rescue!",
    "Man {name} opened the attic door to pure danger, and the Medic yanked the pull-down ladder shut on the attacker's nose — cleanest save all week!",
    "{name} stumbled down the porch steps straight into trouble, and the Medic dove off the railing like WWE Jeff Hardy for the clutch interception!",
    "Yo {name} got trapped inside the laundry nook until the Medic wedged a spinning dryer door open, grabbed their arm, and sprinted back upstairs!",
    "Shit went from zero to hundred! {name} was pinned behind the upright piano, and the Medic rolled that heavy beast forward to block the whole rush!",
    "Not {name} freezing mid-bite on a chopped cheese when the shadow appeared — Medic snatched {name} AND the sandwich cleanly out of harm's way!",
    "Bro {name} lost one Timberland running up the stairs and nearly folded — Medic caught them one-handed at the landing like Odell Beckham!",
    "{name} heard breathing behind the living room drapes, and before anything landed, the Medic tackled the entire curtain rod down on the creep!",
    "Deadass {name} got locked out on the freezing balcony with danger stepping out behind them — Medic smashed the latch open with a dumbbell and pulled them in!",
    "Hold on, somebody rushed {name} near the garage bench, and the Medic hit them with an air horn point blank — sent the villain flying backwards!",
    "{name} got ambushed walking past the linen closet, only for the Medic to swing the broom closet door wide open like a goalie stuffing a penalty kick!",
    "Yo {name} went out to the mailbox alone like a rookie, and the Medic tackled them behind a Prius just in time for the dodge of the century!",
    "Man {name} slipped on the loft rug while dark footsteps closed in — Medic slid knees-first across the wood and yanked them under cover!",
    "Bruh {name} got cornered by the espresso bar, and the Medic launched a pot of hot French roast across the counter to buy a clean getaway!",
    "Word! {name} tried to duke a sneaky shadow in the sunroom, tripped over a beanbag, and the Medic popped out like 'I GOT YOU BRO!'",
    "Ain't nobody beating this Medic tonight! {name} got caught slackin by the cellar stairs and the Medic pulled them up by both belt loops!",
    "{name} walked straight into a dark bathroom setup, and the Medic swung in from the hall rocking emergency gauze and pure fearless energy!",
    "Bro {name} was staring death dead in the hoodie when the Medic tossed a toaster oven across the kitchen tiles and escorted {name} out like VIP!",
    "Nah {name} dropped their phone in the foyer bending over blindly — Medic shoved them clear past the sofa before anything could connect!",
    "Yo {name} got trapped near the pool table in dead silence until the Medic whipped the eight ball into the drywall and snatched {name} clear!",
    "Deadass {name} thought Round {round} was their final chapter — Medic sprinted three flights skipping four stairs at a time for an elite rescue!",
    "{name} ran straight into a locked mudroom door trying to escape, and the Medic kicked the pine panel clean off its frame like Rambo!",
    "Man {name} paused by the snack cart at 2 AM and nearly paid for it — Medic rolled the whole beverage cart straight into the attacker's shins!",
    "Shit was crazy! {name} got stalked around the dining island until the Medic threw a tablecloth like a matador and pulled {name} out!",
    "{name} leaned out the stairwell asking 'who there?' — Medic clapped them down onto the carpet right as a wild swing whiffed over their fitted cap!",
    "Bro {name} got jumped tying loose sneakers on the stoop — Medic burst through the screen door screaming 'WRONG CABIN DIPSHIT!'",
    "Yo {name} tried to hide inside a dark shower stall, got spotted immediately, and the Medic slammed a shower caddy right into the doorway!",
    "Hold up! {name} nearly got packed up beside the microwave — Medic unplugged the toaster, yelled 'CLEAR!', and revived the whole situation!",
    "{name} crept down to check the back gate latch, got cornered between hedges, and the Medic jumped the fence like track season!",
    "Deadass {name} tripped on an extension cord in the den — Medic caught their shoulder mid-drop and blocked the door with a heavy ottoman!",
    "Ain't no exit?! Think again! {name} was trapped in the study until the Medic busted through the side French doors for a Hollywood rescue!",
    "Man {name} heard footsteps in the attic rafters, froze cold, and the Medic yanked them straight down the hatch safely into the hallway!",
    "{name} got caught red-handed sneaking cold pizza at 3 AM — danger lunged, and the Medic deflected with a whole pizza peel like a shield!",
    "Bro {name} walked blind around the hallway bend straight into bad news, and the Medic hip-checked them cleanly out of the danger zone!",
    "Yo {name} dropped both AirPods near the stairs right as somebody crept up — Medic tackled the threat backwards into the coat rack!",
    "Nah bruh, {name} tried to sprint out in oversized fuzzy socks, spun wheels in place, and the Medic scooped them up fireman-carry style!",
    "{name} stood near the cellar freezer completely exposed until the Medic slammed the chest lid down on the attacker's hand — zero mercy!",
    "Word is bond, {name} was one breath away from the dead lounge when the Medic crashed through the pantry shouting 'NOT TODAY MOTHERFUCKER!'",
    "Shit nearly ended in Round {round}! {name} got ambushed on the dock and the Medic hauled them back up the boardwalk like a Coast Guard chopper!",
    "{name} opened the bedroom closet to grab a hoodie and met pure menace — Medic whipped the closet door shut and wedged a dumbbell against it!",
    "Bro {name} walked outside into freezing fog chasing a stray bag — Medic ran out in slides with a bright Maglite blinding the whole ambush!",
    "Yo {name} was locked in a staredown by the hallway radiator when the Medic dropped a heavy laundry basket right from the upstairs balcony!",
    "Man {name} got jumped in the dark garage searching for jumper cables — Medic sparked a flashlight strobe screaming 'GET BACK!'",
    "{name} slid across kitchen tiles into danger's lap, and the Medic hooked them around the waist like a pro linebacker pulling off a stop!",
    "Deadass {name} stepped into the wine room solo like a horror cliché, and the Medic yanked them backwards before the door even clicked shut!",
    "Hold on, {name} panicked at the top of the stairs with nowhere left — Medic tackled the attacker down three steps and patched {name} up!",
    "Bro {name} got pinned between the sofa and glass coffee table — Medic vaulted clean over the cushions and threw hands for the miracle save!",
    "Nah somebody sneaked behind {name} at the arcade cabinet — Medic flipped the power strip, shouted 'DUCK!', and dragged them safely down the hall!",
    "Yo {name} sat helplessly by the sunroom glass while somebody crept near — Medic slammed the patio chair against the pane and broke up the hit!",
    "{name} walked straight into the pantry trap with an empty bowl, and the Medic kicked a five-pound rice bag straight at the ambush!",
    "Ain't no stopping this Medic tonight! {name} caught a sneaky blow in the parlor and got stitched up faster than an F1 pit crew!",
    "Man {name} reached into the hall closet blindly and froze — Medic shoved a vacuum cleaner between them and pulled {name} cleanly out!",
    "{name} tried jumping out a low bedroom window right into trouble outside — Medic caught them by the jacket and hauled them safely inside!",
    "Bro {name} was nodding off on the porch swing when danger tiptoed up — Medic whipped a throw pillow full speed straight into the villain's mug!",
    "Deadass {name} tripped straight over a doormat at the back exit — Medic swept the legs clear and dragged them back behind locked deadbolts!",
    "Yo {name} stayed behind in the den folding blankets — danger crept close, and the Medic burst in blasting siren noises off a Bluetooth speaker!",
    "Shit looked cooked for {name} by the staircase — Medic threw a stack of hardcover encyclopedias down the steps and cleared the landing!",
    "{name} went digging in the fridge at 1:45 AM with headphones on — Medic snatched the headphones off just in time and pulled them behind cover!",
    "Not {name} walking straight into a dark corridor reading memes! Medic grabbed their collar mid-laugh and shoved them inside the safe room!",
    "Hold up, {name} got ambushed reaching for towels in the bath — Medic kicked the door inward, blocked the swing, and pulled off a textbook save!",
    "Bro {name} got trapped behind a broken barstool near the kitchen — Medic hopped the bar and swept the attacker clear across the island!",
    "Word! {name} thought nobody heard them scream in the basement — Medic sprinted down barefoot in boxers and dragged {name} up alive!",
    "{name} was trapped on the icy walkway in zero-grip slides when the Medic tossed rock salt and hauled them right over the threshold!",
    "Yo {name} ducked behind a flimsy lamp shade when trouble walked in — Medic tackled the threat off their feet before the bulb even shattered!",
    "Man {name} opened the side door expecting Uber Eats and saw real smoke — Medic slammed the deadbolt and pulled them into the hall!",
    "Deadass {name} nearly took an express trip off the roster by the piano — Medic slammed five heavy keys screaming 'MEDIC IN THE BUILDING!'",
    "{name} got jumped beside the basement washer mid-spin cycle — Medic stuffed an oversized duvet cleanly over the attacker's head for the steal!",
    "Bro {name} ran smack into a hallway dead end clutching a pillow — Medic appeared from the side alcove with elite reflexes and shut it down!",
    "Nah {name} stayed out late staring at stars on the rooftop deck — danger crept up, and the Medic hauled them safely down the roof hatch!",
    "Yo {name} panicked reaching for the kitchen light switch — Medic flipped the ceiling fan light on full brightness and scared the snake clean out!",
    "Shit got intense by the billiard rack! {name} got cornered fast until the Medic lunged across the green felt and grabbed them safely out!",
    "{name} dropped their keys under the parked Escalade while footsteps approached — Medic popped the alarm panic button and dragged them inside!",
    "Ain't nobody dying on this shift! {name} caught a blindside ambush near the pantry and got saved by an all-pro Medic tackle!",
    "Man {name} wandered into the dark conservatory chasing a draft — Medic tackled them cleanly behind the stone planter before anything hit!",
    "Bro {name} was frozen solid beside the coat hooks in total darkness when the Medic burst through shouting 'MOVE BITCH, WE LEAVING!'",
    "Deadass {name} got snuck while trying to fix a jammed window latch — Medic jammed a baseball trophy straight into the lock to seal out the threat!",
    "{name} slipped down two wet basement stairs directly into danger — Medic caught them by one sleeve and yanked them up like cliffhanger mode!",
    "Yo {name} walked onto the dark porch looking for an errant sandal — Medic snatched them backward into the foyer just as the porch light flickered!",
    "Hold on, {name} got boxed inside the corner booth of the game room — Medic vaulted the table edge and dragged them cleanly past the doorway!",
    "{name} heard breathing right behind them in the pantry and closed their eyes — opened them to see the Medic standing tall with bandages ready!",
    "Bro {name} almost got checked out beside the firewood rack — Medic tossed a heavy birch log across the floor and pulled {name} to safety!",
    "Nah bruh, somebody had {name} cornered inside the stairwell landing until the Medic came flying down on a plastic sled screaming 'COMING THROUGH!'",
    "Word is bond, {name} caught the nastiest scare of Round {round} in the sunroom — Medic shut the glass sliders and locked the whole wing down!",
    "Yo {name} went searching the utility closet for AA batteries and walked straight into a nightmare — Medic yanked them clear out by the belt!",
    "Man {name} froze dead in tracks hearing the mudroom latch turn — Medic leaped out from the kitchen screaming 'NOT MY MANS!' for the clutch save!",
    "Shit nearly went sideways! {name} got rushed near the front veranda, and the Medic popped a flashbang-bright phone strobe right in the shadows!",
    "{name} got pinned near the linen shelf holding extra pillows — Medic swung a rolled-up bath rug like a heavy broomstick and cleared the whole lane!",
    "Bro {name} tripped on a rogue dumbbell by the loft rail — danger lunged, and the Medic snatched them backwards with elite goalkeeper hands!",
    "Deadass {name} looked cooked next to the downstairs coffee bar — Medic slammed the heavy espresso tamper into the gap and dragged them free!",
    "Not {name} surviving a 3 AM hall ambush purely because the Medic kicked open the pantry yelling 'BODEGA CLOSED, GET THE FUCK BACK!'"
];

const QUIET_STORIES = [
    "Hold up... EVERYBODY actually stayed in bed and minded their damn business in Round {round}?! Security finally earned their bread tonight, word!",
    "Rain pouring, thunder booming, and somehow ZERO fools walked into a dark hallway tonight — whole cabin woke up breathing!",
    "Yo nobody even stepped foot near the fridge at 2 AM?! Deadass everybody locked their doors and slept like babies — rare peaceful morning!",
    "Ain't nobody slippin tonight?! Gundas crept through the living room, saw every deadbolt bolted shut, and walked right back empty-handed!",
    "Word is bond, first quiet dawn at the cabin — nobody snuck out for snacks, nobody got caught slippin, everybody still standing!"
];

const KILL_ANIM_CATALOG = {
    stairs_ambush: {
        key: 'stairs_ambush',
        label: 'Stairwell & Basement Ambush',
        badge: '🪜 STAIRWELL AMBUSH',
        sfx: 'knife_slice'
    },
    kitchen_snack: {
        key: 'kitchen_snack',
        label: 'Kitchen & Snack Raid',
        badge: '🍕 KITCHEN AMBUSH',
        sfx: 'knife_slice'
    },
    slip_fall: {
        key: 'slip_fall',
        label: 'Slip, Trip & Tumble',
        badge: '💫 WIPEOUT EXIT',
        sfx: 'card_deny'
    },
    tech_distracted: {
        key: 'tech_distracted',
        label: 'Phone & Screen Distraction',
        badge: '📱 DISTRACTED BY TECH',
        sfx: 'clue'
    },
    door_closet: {
        key: 'door_closet',
        label: 'Closet, Door & Wardrobe Trap',
        badge: '🚪 DOORWAY AMBUSH',
        sfx: 'door_open'
    },
    freeze_out: {
        key: 'freeze_out',
        label: 'Exposed Outdoors & Chilled',
        badge: '❄️ CAUGHT OUTSIDE',
        sfx: 'nightfall'
    },
    breaker_blackout: {
        key: 'breaker_blackout',
        label: 'Blackout & Circuit Breaker Zap',
        badge: '⚡ LIGHTS CUT',
        sfx: 'gavel'
    },
    folded_couch: {
        key: 'folded_couch',
        label: 'Folded / Furniture Squash',
        badge: '🛋️ FOLDED FLAT',
        sfx: 'gavel'
    },
    spotlight_exposed: {
        key: 'spotlight_exposed',
        label: 'Noise, Neon & Cover Blown',
        badge: '📢 BLEW THEIR COVER',
        sfx: 'alert'
    },
    wildlife_chaos: {
        key: 'wildlife_chaos',
        label: 'Critter & Squeaky Chaos',
        badge: '🦝 WILDLIFE SETUP',
        sfx: 'card_deny'
    },
    trap_bonk: {
        key: 'trap_bonk',
        label: 'Sudden Ambush & Heavy Bonk',
        badge: '💥 LIGHTS OUT HIT',
        sfx: 'knife_slice'
    }
};

function buildStoryMatcherPattern(tpl) {
    return tpl
        .replace(/\{name\}|\{round\}/g, '___')
        .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        .replace(/___/g, '.+?');
}

const KILL_STORY_MATCHERS = KILL_STORY_ENTRIES.map((e, idx) => ({
    idx,
    anim: e.anim,
    beat: e.beat,
    re: new RegExp(`^${buildStoryMatcherPattern(e.text)}$`, 'i')
}));

function classifyKillStoryAnim(text) {
    const raw = String(text || '').trim();
    const exact = KILL_STORY_MATCHERS.find(m => m.re.test(raw));
    if (exact) return exact.anim;
    const s = raw.toLowerCase();
    if (/raccoon|squeaky dog toy|goldfish/.test(s)) return 'wildlife_chaos';
    if (/circuit box|hall lamp|hallway bulb|shutting off all the lights|kitchen breaker|lights flickered/.test(s)) return 'breaker_blackout';
    if (/stairwell|top of the stairs|spiral staircase|walked downstairs|bannister|bottom step|wine cellar|forgotten chapstick/.test(s)) return 'stairs_ambush';
    if (/sectional sofa|recliner|pool table|folding chairs/.test(s)) return 'folded_couch';
    if (/thirst trap|tiktok|ring light|facetime|airpods|ring doorbell|wi-fi|headphones|earbud|pac-man|beat tag|group chat/.test(s)) return 'tech_distracted';
    if (/neon glow-in-the-dark|squeaky basketball|sneezed|snored|singing r&b|whistling|monologue|humming|voice cracked|doritos flavors/.test(s)) return 'spotlight_exposed';
    if (/mudroom|linen closet|coat closet|shower curtain|attic hatch|bathroom door|wardrobe|bedroom knob|velvet curtains|coat hooks|creakiest plank/.test(s)) return 'door_closet';
    if (/freezer|fridge|shredded cheese|cheddar|microwav|chicken parm|tupperware|wings|kettle chips|bacon|garlic powder|ice cream|oreos|soup pot|waffles|ramen|snack jar|pantry|cereal/.test(s)) return 'kitchen_snack';
    if (/porch|driveway|hot tub|balcony|glizzies|smoke break|altima|wet deck|mailbox|dock|rooftop|radiator|window|patio|uber eats|stoop|shiesty/.test(s)) return 'freeze_out';
    if (/socks on polished oak|slippers|crocs|screen door|peloton|extra blankets/.test(s)) return 'slip_fall';
    return 'trap_bonk';
}

function classifyKillStoryBeat(text) {
    const raw = String(text || '').trim();
    const exact = KILL_STORY_MATCHERS.find(m => m.re.test(raw));
    if (exact) return exact.beat;
    return null;
}

const KILL_STORY_ANIMS = KILL_STORY_ENTRIES.map(e => e.anim);
const KILL_STORY_BEATS = KILL_STORY_ENTRIES.map(e => e.beat);

function createShuffledDeck(len, usedArr) {
    const usedSet = Array.isArray(usedArr) ? new Set(usedArr) : null;
    const indices = [];
    for (let i = 0; i < len; i++) {
        if (!usedSet || !usedSet.has(i)) indices.push(i);
    }
    if (!indices.length) {
        if (Array.isArray(usedArr)) usedArr.length = 0;
        for (let i = 0; i < len; i++) indices.push(i);
    }
    for (let i = indices.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [indices[i], indices[j]] = [indices[j], indices[i]];
    }
    return indices;
}

const globalKillDeck = [];
const globalSaveDeck = [];
const globalQuietDeck = [];

function drawIndex(poolLen, globalDeck, usedArr) {
    const usedSet = Array.isArray(usedArr) ? new Set(usedArr) : null;
    for (let attempt = 0; attempt < poolLen; attempt++) {
        if (globalDeck.length === 0) {
            globalDeck.push(...createShuffledDeck(poolLen));
        }
        const idx = globalDeck.pop();
        if (!usedSet || !usedSet.has(idx)) {
            if (Array.isArray(usedArr)) usedArr.push(idx);
            return idx;
        }
    }
    const fresh = createShuffledDeck(poolLen, usedArr);
    const idx = fresh[0];
    if (Array.isArray(usedArr)) usedArr.push(idx);
    return idx;
}

function formatNightStoryDetails({ type, targetName, round, match }) {
    const safeName = String(targetName || 'Somebody');
    const safeRound = String(round || 1);
    let template = '';
    let storyIdx = -1;
    let deathAnim = null;
    let storyBeat = null;
    if (type === 'killed') {
        const used = match && (Array.isArray(match.usedKillStoryIds) ? match.usedKillStoryIds : (match.usedKillStoryIds = []));
        storyIdx = drawIndex(KILL_STORIES.length, globalKillDeck, used);
        template = KILL_STORIES[storyIdx];
        deathAnim = KILL_STORY_ANIMS[storyIdx] || classifyKillStoryAnim(template);
        storyBeat = KILL_STORY_BEATS[storyIdx] || null;
    } else if (type === 'saved') {
        const used = match && (Array.isArray(match.usedSaveStoryIds) ? match.usedSaveStoryIds : (match.usedSaveStoryIds = []));
        storyIdx = drawIndex(SAVE_STORIES.length, globalSaveDeck, used);
        template = SAVE_STORIES[storyIdx];
    } else {
        const used = match && (Array.isArray(match.usedQuietStoryIds) ? match.usedQuietStoryIds : (match.usedQuietStoryIds = []));
        storyIdx = drawIndex(QUIET_STORIES.length, globalQuietDeck, used);
        template = QUIET_STORIES[storyIdx];
    }
    return {
        text: template
            .replace(/\{name\}/g, safeName)
            .replace(/\{round\}/g, safeRound),
        deathAnim,
        storyIdx,
        storyBeat
    };
}

function formatNightStory(opts) {
    return formatNightStoryDetails(opts).text;
}

module.exports = {
    KILL_STORIES,
    SAVE_STORIES,
    QUIET_STORIES,
    KILL_ANIM_CATALOG,
    KILL_STORY_ANIMS,
    KILL_STORY_BEATS,
    classifyKillStoryAnim,
    classifyKillStoryBeat,
    formatNightStoryDetails,
    formatNightStory
};
