/* The Cookbook's small drawings: what goes into a dish, and what it's made
 * with. Drawn as the dishes are (cookbook-drawings.sys.mjs), a colour wash
 * under ink lines, on a 64 × 64 box. `pantryFor` picks a recipe's own
 * ingredients for its page and its cards, `toolsFor` the tools its steps
 * name. No Gecko or DOM APIs, so `browser/tests` runs it in Node. */

const ROUND = "M14 30c2-14 14-20 26-18s18 14 14 26-16 16-28 13S12 42 14 30z";
const WIDE = "M8 34c0-13 12-19 25-19s23 7 23 19-11 18-24 18S8 47 8 34z";
const TALL = "M18 24c2-12 12-17 20-14s13 14 10 27-11 19-19 17-14-16-11-30z";

/** [id, label, wash (light, dark), blob, ink paths, words]. In order: the
 * first whose words an ingredient has is its drawing, so "coconut milk" is
 * a coconut and "peanut butter" nuts. An empty drawing (no paths) is an
 * ingredient that would otherwise be taken for another. */
const INGREDIENTS = [
  ["", "", [], "", [], /\b(stock|broth|bouillon|baking (soda|powder)|vinegar|water|cooking spray|cream of tartar|food colou?ring)\b/i],
  ["coconut", "Coconut", ["#e3cdb0", "#8f7a5c"], ROUND, ["M32 14c12 0 19 8 19 18S44 51 32 51 13 42 13 32s7-18 19-18z", "M32 20c8 0 13 5 13 12s-5 12-13 12-13-5-13-12 5-12 13-12z", "M16 24l-3-3M48 24l3-3M20 47l-3 4M44 47l3 4"], /\bcoconuts?\b/i],
  ["nuts", "Nuts", ["#dcb68a", "#92704a"], WIDE, ["M24 18c8-4 14 4 12 14s-10 18-18 14-8-24 6-28z", "M24 20c0 8-2 16-6 24", "M44 28c8 0 10 8 8 15s-10 9-14 4-2-19 6-19z", "M45 30c-1 6-2 11-5 16"], /\b(nuts?|almonds?|walnuts?|pecans?|peanuts?|cashews?|hazelnuts?|pistachios?|pine nuts|tahini)\b/i],
  ["egg", "Eggs", ["#f4dfae", "#a08e5e"], WIDE, ["M25 18c8 0 13 11 13 20 0 8-6 12-13 12s-13-4-13-12c0-9 5-20 13-20z", "M39 24c8-1 14 9 14 17 0 6-5 9-11 9-2 0-4 0-6-1", "M19 32c1-4 3-7 5-8"], /\b(eggs?|egg (whites?|yolks?))\b(?! noodles)/i],
  ["pasta", "Pasta", ["#f0cd88", "#a08850"], ROUND, ["M12 24l26-10 4 9-26 10z", "M22 40l24-12 5 9-25 12z", "M38 14c4 1 6 5 4 9M46 28c4 1 6 5 5 9", "M18 27l18-7M27 43l18-9", "M14 44l4 8M20 46l-4 6"], /\b(pasta|spaghetti|penne|rigatoni|linguine|fettuccine|tagliatelle|macaroni|orzo|lasagn[ae]|noodles?|udon|soba|ramen|vermicelli|gnocchi)\b/i],
  ["chocolate", "Chocolate", ["#b88e72", "#7a5846"], ROUND, ["M18 14l28 4-5 34-28-4z", "M16 26l28 4M14 37l29 4M32 16l-5 34", "M22 19l4 1M36 21l4 1M20 30l4 1"], /\b(chocolate|cocoa|cacao|chocolate chips)\b/i],
  ["cream", "Milk and cream", ["#bcd6e4", "#66808e"], TALL, ["M25 10h14v7H25z", "M26 17c0 6-7 8-7 16v17c0 3 2 4 4 4h18c2 0 4-1 4-4V33c0-8-7-10-7-16", "M19 36c5 3 8-2 13 0s8 3 13 0", "M25 42v7"], /\b(milk|buttermilk|cream|half[- ]and[- ]half|cr[eè]me fra[iî]che|yogh?urt|kefir)\b(?! cheese)/i],
  ["butter", "Butter", ["#f6dc7c", "#a8944c"], WIDE, ["M12 30l28-8 12 6-28 9z", "M12 30v12l12 7V37M52 28v12l-28 9", "M34 34v12M42 32v11", "M8 52h48"], /\b(butter|ghee|margarine|shortening)\b(?!nut)/i],
  ["cheese", "Cheese", ["#f6cf62", "#a88c36"], WIDE, ["M10 34l32-16c6 2 11 8 12 16z", "M10 34h44v14H10z", "M20 39a3 3 0 1 0 .1 0M34 41a2.500 2.500 0 1 0 .1 0M44 37a2 2 0 1 0 .1 0", "M36 26a2.500 2 0 1 0 .1 0"], /\b(cheese|parmesan|parmigiano|cheddar|mozzarella|feta|ricotta|gruy[eè]re|pecorino|mascarpone|provolone|gouda|halloumi|burrata|brie)\b/i],
  ["oil", "Olive oil", ["#cfd57c", "#808844"], TALL, ["M28 8h8v10h-8z", "M28 18c0 6-8 8-8 16v18c0 2 1 3 3 3h18c2 0 3-1 3-3V34c0-8-8-10-8-16", "M20 36h24v11H20z", "M28 41c2-3 6-3 8 0-2 3-6 3-8 0z"], /\b(oil)\b/i],
  ["honey", "Honey", ["#f0bd5a", "#a07c30"], ROUND, ["M20 18h24v6H20z", "M20 24c-6 4-7 8-7 14 0 8 5 14 11 14h16c6 0 11-6 11-14 0-6-1-10-7-14", "M16 36c5 4 9-2 14 1s7 4 11 0 6-1 10 0", "M40 18l8-10M48 8l5 3"], /\b(honey|maple syrup|molasses|golden syrup|agave|treacle|corn syrup)\b/i],
  ["bread", "Bread", ["#e8bd7a", "#a07e48"], WIDE, ["M14 30c-6-6-1-14 7-13h22c8-1 13 7 7 13v20H14z", "M20 28c-2-4 0-6 4-6h16c4 0 6 2 4 6v16H20z", "M28 30l1 1M36 34l1 1M27 39l1 1"], /\b(bread ?crumbs|panko|bread(?! flour)|baguette|ciabatta|brioche|tortillas?|pita|croutons)\b/i],
  ["flour", "Flour", ["#e6dcc6", "#8e8570"], TALL, ["M18 18c4-4 24-4 28 0l3 34c-8 4-26 4-34 0z", "M18 18c4 3 24 3 28 0", "M22 12c6-3 14-3 20 0l4 6M22 12l-4 6", "M32 28v18M32 34c-5 0-6-3-6-6M32 34c5 0 6-3 6-6M32 41c-5 0-6-3-6-6M32 41c5 0 6-3 6-6"], /\b(flour|corn ?starch|cornmeal|semolina|yeast|oats|oatmeal)\b/i],
  ["cinnamon", "Cinnamon", ["#d2a07c", "#8a6246"], WIDE, ["M10 40l38-20 4 7-38 20z", "M10 40a4 4 0 1 0 4 7", "M12 26l36 16-3 7-36-16z", "M22 34l20-10M22 34l18 8", "M20 40l24-13"], /\b(cinnamon|nutmeg|(?<!garlic )cloves(?! (of )?garlic)|allspice|cardamom|star anise|cumin|paprika|turmeric|coriander seeds?|curry powder|garam masala|spice)\b/i],
  ["salt", "Salt and pepper", ["#d4d8da", "#747c80"], WIDE, ["M14 24h14l3 26H11z", "M14 24c0-10 14-10 14 0M19 19l.1 1M23 19l.1 1M21 16l.1 1", "M36 24h14l3 26H33z", "M36 24c0-10 14-10 14 0M40 19h6M43 16v6", "M14 34h14M36 34h14"], /\b(salt|(black|white|ground) pepper|peppercorns?)\b|^(freshly )?(ground )?pepper\b/i],
  ["sugar", "Sugar", ["#ecdcd0", "#93827a"], WIDE, ["M14 30l14-6 12 6-13 7z", "M14 30v13l13 7V37M40 30v13l-13 7", "M40 26l8-4 9 5-9 5-8-4", "M57 27v10l-9 5V32", "M22 30l2 1M29 28l2 1"], /\b(sugar|sprinkles|sweetener)\b/i],
  ["garlic", "Garlic", ["#e6dbe6", "#8c7e8e"], ROUND, ["M32 12c0 8 3 11 9 16 9 7 9 22-9 22s-18-15-9-22c6-5 9-8 9-16z", "M32 22c-5 9-6 18-2 28M32 22c5 9 6 18 2 28", "M32 12c2-3 5-4 7-3", "M27 52l-2 3M32 53v3M37 52l2 3"], /\b(garlic)\b/i],
  ["onion", "Onion", ["#d6a4bc", "#86586e"], ROUND, ["M32 14c1 8 19 10 19 22 0 9-9 14-19 14s-19-5-19-14c0-12 18-14 19-22z", "M32 18c-8 8-10 22-4 32M32 18c8 8 10 22 4 32", "M30 14l-4-7M33 14l1-8M35 15l6-6", "M28 52l-2 4M32 52v4M36 52l2 4"], /\b(onions?|shallots?|leeks?|scallions?|spring onions?|chives)\b/i],
  ["tomato", "Tomatoes", ["#ee8468", "#a04c38"], WIDE, ["M32 20c13-4 21 4 21 14s-9 18-21 18-21-8-21-18 8-18 21-14z", "M32 20c-6-1-9 1-11 5 5 1 8-1 11-5zM32 20c6-1 9 1 11 5-5 1-8-1-11-5z", "M32 20c0 4 1 7 0 9M32 20c0-4 1-7 4-9", "M18 36c0 4 2 7 5 9"], /\b(tomato(es)?|passata|marinara|ketchup)\b/i],
  ["lime", "Lime", ["#bcd970", "#748c36"], ROUND, ["M32 14c11 0 18 8 18 18s-7 18-18 18-18-8-18-18 7-18 18-18z", "M32 19c8 0 13 6 13 13s-5 13-13 13-13-6-13-13 5-13 13-13z", "M32 20v24M20 32h24M24 23l16 18M40 23L24 41"], /\b(limes?|lime (juice|zest))\b/i],
  ["orange", "Orange", ["#f4b05c", "#a87430"], ROUND, ["M30 18c11 0 18 7 18 17s-7 17-18 17-18-7-18-17 7-17 18-17z", "M30 18c1-4 3-6 6-8", "M34 14c4-7 12-7 17-3-3 6-11 8-17 3z", "M20 32l.1 1M26 42l.1 1M36 38l.1 1M38 28l.1 1M28 26l.1 1"], /\b(oranges?|clementines?|tangerines?|grapefruit|mandarins?)\b/i],
  ["lemon", "Lemon", ["#f8e06a", "#a8963c"], WIDE, ["M12 32c4-10 12-14 21-14s14 4 17 10l5 2-3 6c-3 9-11 14-20 14-10 0-17-6-19-13l-4-2z", "M22 28c3-4 7-5 11-5", "M44 38l1 1M36 43l1 1M26 41l1 1", "M46 20c0-5 4-8 9-8 0 5-4 9-9 8z"], /\b(lemons?|lemon (juice|zest))\b/i],
  ["apple", "Apple", ["#ec8c78", "#9e5444"], ROUND, ["M32 22c6-6 18-3 18 10 0 11-8 21-14 20-2 0-3-1-4-1s-2 1-4 1c-6 1-14-9-14-20 0-13 12-16 18-10z", "M32 22c0-5 1-9 4-12", "M36 14c4-5 10-5 13-2-3 5-9 6-13 2z", "M20 30c1-3 3-4 5-4"], /\b(apples?|cider|pears?|quince)\b/i],
  ["banana", "Bananas", ["#f8de70", "#a89440"], WIDE, ["M14 16c0 16 12 30 34 30 4 0 7-2 7-5-16 1-28-9-33-26z", "M14 16l2-5h5l1 4", "M12 20c-4 16 8 32 28 33 4 0 6-2 7-5", "M22 28c4 8 12 14 22 15"], /\b(bananas?|plantains?)\b/i],
  ["cherries", "Cherries", ["#de6e78", "#92404a"], WIDE, ["M20 34c7 0 11 4 11 9s-4 9-11 9-10-4-10-9 4-9 10-9z", "M44 32c6 0 10 4 10 9s-4 9-10 9-10-4-10-9 4-9 10-9z", "M20 35c2-12 10-20 22-25M44 33c0-9-1-16-2-23", "M42 10c5-3 11-1 14 4-6 3-11 1-14-4z", "M14 41l1-3M39 39l1-3"], /\b(cherr(y|ies)(?! tomato)|cranberr(y|ies)|grapes?|raisins?|currants?)\b/i],
  ["berries", "Berries", ["#e58a9c", "#964e60"], ROUND, ["M20 24c8-5 20-3 23 4 2 9-6 20-16 25-9-6-14-20-7-29z", "M20 24c2-3 5-3 8-1 1-3 5-4 8-2 2-1 5 1 7 7", "M29 21l2-9", "M22 34l1 1M30 32l1 1M36 38l1 1M27 42l1 1M35 29l1 1", "M50 38a5 5 0 1 0 .1 0M47 41l3 2 3-2"], /\b((straw|blue|rasp|black)?berr(y|ies)|strawberr(y|ies)|blueberr(y|ies)|raspberr(y|ies)|blackberr(y|ies)|jam)\b/i],
  ["peach", "Peach", ["#f6b48a", "#a8704e"], ROUND, ["M32 20c10-6 19 2 19 13 0 11-9 19-19 19s-19-8-19-19c0-11 9-19 19-13z", "M32 20c-4 8-4 16 0 24", "M32 20c0-4 2-7 5-9", "M36 15c4-6 11-6 15-2-4 6-11 6-15 2z"], /\b(peach(es)?|apricots?|nectarines?|plums?|mango(es)?)\b/i],
  ["pumpkin", "Pumpkin", ["#eea25c", "#a06a30"], WIDE, ["M32 22c8-4 22-1 22 13S42 52 32 50c-10 2-22-1-22-15s14-17 22-13z", "M32 22c-7 6-7 22 0 28M32 22c7 6 7 22 0 28M22 21c-7 8-7 20-1 28M42 21c7 8 7 20 1 28", "M32 22c0-5-2-7-5-9l4-3c3 3 5 7 5 12"], /\b(pumpkins?|squash|butternut|sweet potato(es)?|yams?)\b/i],
  ["carrot", "Carrots", ["#f2a462", "#a26a34"], ROUND, ["M42 22c4 5 2 9-3 13L14 53c-3 1-4 0-3-3l17-25c5-5 10-7 14-3z", "M34 24l4 4M27 32l5 4M22 41l4 3", "M42 22c-1-6 1-11 5-14M42 22c3-5 7-7 12-7M42 22c5-1 9 0 13 3"], /\b(carrots?|parsnips?|turnips?|beets?|radish(es)?)\b/i],
  ["potato", "Potatoes", ["#ddbb8c", "#8f744c"], WIDE, ["M12 34c-2-10 8-17 20-16s20 8 18 18-12 14-22 13-15-7-16-15z", "M22 28l2 1M34 25l2 1M28 38l2 1M41 34l2 1M36 43l2-1M20 39l1 1", "M48 40c4-1 8 2 8 6s-4 7-9 7-9-2-10-5"], /\b(potato(es)?)\b/i],
  ["mushroom", "Mushrooms", ["#d9c4aa", "#8a765e"], ROUND, ["M10 32c0-12 10-19 22-19s22 7 22 19c0 3-44 3-44 0z", "M25 34c2 6 1 12-1 16 3 3 13 3 16 0-2-4-3-10-1-16", "M22 22a2 2 0 1 0 .1 0M34 18a2 2 0 1 0 .1 0M43 25a2 2 0 1 0 .1 0", "M18 33l4 1M42 34l4-1"], /\b(mushrooms?|porcini|shiitake|cremini|portobello)\b/i],
  ["chilipepper", "Chilies", ["#e8705a", "#9a4232"], ROUND, ["M42 18c6 4 6 14-2 22S20 53 10 52c8-4 13-10 17-18s7-19 15-16z", "M42 18c-5 0-8 2-10 6 5 1 9 0 12-1", "M42 18c0-5 3-8 8-9", "M36 30c-2 5-5 9-9 12"], /\b(chil(l)?i(es|s)?|chiles?|jalape[nñ]os?|serranos?|cayenne|red pepper flakes|sriracha|habanero|chipotles?|gochujang)\b/i],
  ["pepper", "Bell pepper", ["#e9a058", "#9e6830"], ROUND, ["M32 20c6-6 19-3 19 8 0 10-3 24-10 24-4 0-5-3-9-3s-5 3-9 3c-7 0-10-14-10-24 0-11 13-14 19-8z", "M32 20c-4 6-5 14-4 22M32 20c4 6 5 14 4 22", "M32 20c0-5 1-8 5-10", "M25 19c4 3 10 3 14 0"], /\b((bell|red|green|yellow|orange|sweet) peppers?|peppers|capsicums?)\b/i],
  ["corn", "Corn", ["#f6d662", "#a8923c"], TALL, ["M32 8c8 4 10 16 9 28-1 8-4 14-9 14s-8-6-9-14c-1-12 1-24 9-28z", "M28 14v32M36 14v32M25 22h14M23 30h18M24 38h16", "M23 32c-8 2-10 12-6 22 8-1 14-3 15-6M41 32c8 2 10 12 6 22-8-1-14-3-15-6"], /\b(corn|hominy|sweetcorn)\b/i],
  ["avocado", "Avocado", ["#b8d07a", "#708642"], TALL, ["M32 9c7 0 9 8 11 16 2 5 5 8 5 14 0 9-7 15-16 15s-16-6-16-15c0-6 3-9 5-14 2-8 4-16 11-16z", "M32 14c4 0 6 6 7 12 2 5 4 8 4 13 0 6-5 10-11 10s-11-4-11-10c0-5 2-8 4-13 1-6 3-12 7-12z", "M32 31a7 7 0 1 0 .1 0"], /\b(avocados?)\b/i],
  ["broccoli", "Broccoli", ["#a4cc88", "#648a50"], ROUND, ["M14 32c-6-6 0-14 7-12 2-9 14-11 18-4 8-3 14 5 11 11 5 5-1 11-7 9H20c-3 1-6-1-6-4z", "M24 36c2 4 4 8 3 16h11c-1-8 1-12 3-16", "M32 38v10M22 24c2 2 4 2 6 0M34 22c2 2 5 2 7 0M28 30c2 2 5 2 7 0"], /\b(broccoli(ni)?|cauliflower|cabbage|brussels sprouts?|bok choy)\b/i],
  ["greens", "Greens", ["#a8d08a", "#668c4c"], ROUND, ["M30 54c-2-8-14-10-14-24 0-10 8-19 17-22 8 6 14 14 14 24 0 12-13 14-17 22z", "M32 12c-1 14-2 28-2 42", "M31 24l-8-5M31 32l-10-4M31 40l-8-3M32 24l8-4M31 33l10-5M31 41l8-4"], /\b(spinach|kale|lettuce|arugula|rocket|chard|greens|romaine|endive|asparagus|celery|fennel)\b/i],
  ["peas", "Peas and beans", ["#b2d47c", "#6e8e40"], WIDE, ["M8 26c8 20 32 26 48 12-10-4-14-2-22-4S18 24 8 26z", "M20 30a4 4 0 1 0 .1 0M29 33a4.500 4.500 0 1 0 .1 0M39 34a4 4 0 1 0 .1 0", "M8 26c-1-4 0-7 3-9M56 38l4-2"], /\b(peas?|snow peas|edamame|green beans|beans?|lentils?|chickpeas?|garbanzos?)\b/i],
  ["cucumber", "Cucumber", ["#b4d690", "#6c8c50"], WIDE, ["M10 44c-4-8 2-13 8-15l24-13c8-3 14 5 9 11L26 47c-6 5-13 4-16-3z", "M20 50a8 7 0 1 1 .1 0M44 38a8 7 0 1 0 .1 0", "M44 42v5M41 45h6", "M26 32l2 1M34 28l2 1M40 22l2 1"], /\b(cucumbers?|zucchini|courgettes?|gherkins?|pickles?|eggplants?|aubergines?)\b/i],
  ["ginger", "Ginger", ["#e6c890", "#947c4c"], WIDE, ["M10 38c0-7 7-8 12-7-2-8 2-15 8-14s6 8 5 14c6-6 14-9 18-4s-2 12-9 14c4 5 2 11-4 10s-7-5-9-8c-6 6-21 6-21-5z", "M18 36c1 3 1 5 0 7M28 24c2 1 5 1 6 0M44 30c1 2 2 4 1 7M34 40l3 3"], /\b(ginger|galangal|lemongrass|horseradish)\b/i],
  ["herbs", "Herbs", ["#aad290", "#668c50"], TALL, ["M32 56c0-16 0-30 2-46", "M33 20c-8 0-13-4-14-10 8-1 13 3 14 10zM33 20c7 0 13-3 15-9-8-2-14 2-15 9z", "M32 34c-9 0-15-4-17-11 9-1 16 3 17 11zM32 34c9 0 15-3 18-10-9-2-17 2-18 10z", "M32 47c-7 0-12-3-14-8 7-1 13 2 14 8zM32 47c7 0 12-3 14-8-7-1-13 2-14 8z"], /\b(basil|parsley|cilantro|coriander|mint|dill|thyme|rosemary|oregano|sage|tarragon|marjoram|bay lea(f|ves)|herbs?)\b/i],
  ["rice", "Rice", ["#dfd8c4", "#8a836e"], WIDE, ["M10 34h44c0 12-9 18-22 18S10 46 10 34z", "M14 34c2-10 9-15 18-15s16 5 18 15", "M22 27l3 1M30 23l3 1M38 27l3-1M28 30l3 1M44 31l2 1", "M6 56h52"], /\b(rice|risotto|arborio|quinoa|couscous|farro|barley|bulgur)\b/i],
  ["bacon", "Bacon", ["#e89a8a", "#985a4e"], WIDE, ["M10 22c8-6 14 6 22 0s14-4 22 0v10c-8-4-14-6-22 0s-14-6-22 0z", "M10 27c8-6 14 6 22 0s14-4 22 0", "M10 40c8-6 14 6 22 0s14-4 22 0v10c-8-4-14-6-22 0s-14-6-22 0z", "M10 45c8-6 14 6 22 0s14-4 22 0"], /\b(bacon|pancetta|prosciutto|ham|guanciale|salami|pepperoni)\b/i],
  ["chicken", "Chicken", ["#ecbe8c", "#9c7448"], ROUND, ["M22 14c10-6 26 2 27 16 0 10-8 14-15 13-4 0-6 2-9 5l-5-5c2-3 4-5 3-9-6-5-9-15-1-20z", "M25 48l-7 6c-1 4-7 3-6-1-4 1-5-5-1-6l9-4", "M28 18c6-1 13 4 14 11"], /\b(chicken|turkey|duck|drumsticks?|thighs?|wings)\b/i],
  ["shrimp", "Shrimp", ["#f4a88e", "#a46652"], ROUND, ["M44 16c-16-6-32 4-32 18 0 11 10 18 21 16 3-1 4-5 1-7-8 1-12-3-12-9 0-8 9-13 20-10 4 0 6-6 2-8z", "M30 14c0 5 1 8 4 10M20 20c1 4 3 6 6 7M13 30c4 1 6 2 9 2M14 41c3-1 6-2 8-4", "M34 43l8-2M33 50l8 4", "M42 17l12-8M44 20l12-3"], /\b(shrimps?|prawns?|scallops?|crab|lobster|mussels|clams|oysters|squid)\b/i],
  ["fish", "Fish", ["#a4cbdc", "#5e8090"], WIDE, ["M10 34c10-14 28-14 38 0-10 14-28 14-38 0z", "M48 34l9-9v18z", "M19 31a1.500 1.500 0 1 0 .1 0", "M26 27c3 5 3 9 0 14M34 27c2 5 2 9 0 14"], /\b(fish|salmon|cod|tuna|trout|halibut|anchov(y|ies)|sardines?|mackerel|snapper|tilapia)\b/i],
  ["meat", "Meat", ["#e59486", "#965046"], WIDE, ["M10 34c0-12 14-19 27-16s18 12 15 20-14 13-24 12S10 44 10 34z", "M16 34c1-8 11-13 21-11s12 9 10 14-10 8-18 8-13-4-13-11z", "M36 29a4 3 0 1 0 .1 0", "M22 32c3 2 6 2 9 1M24 39c4 1 7 1 10 0"], /\b(beef|steak|pork|lamb|veal|sausages?|chorizo|brisket|ribs|mince)\b/i],
  ["tofu", "Tofu", ["#ece6d2", "#8e8a74"], WIDE, ["M10 28l24-8 20 8-23 9z", "M10 28v14l21 9V37M54 28v14l-23 9", "M20 28l3 1M32 26l3 1M42 29l2 1M18 38l2 1"], /\b(tofu|tempeh|seitan)\b/i],
  ["wine", "Wine", ["#c98298", "#7e485a"], TALL, ["M20 10h24c2 14-2 24-12 24S18 24 20 10z", "M32 34v18M22 54h20", "M20 21c5 3 8-2 12 0s8 2 12 0"], /\b(wine|sherry|marsala|brandy|rum|bourbon|whiske?y|vodka|beer|stout|liqueur|tequila)\b/i],
  ["sauce", "Bottle of sauce", ["#c69472", "#7c563c"], TALL, ["M28 8h8v8h-8z", "M28 16v8c-6 3-8 7-8 12v15c0 2 1 4 4 4h16c3 0 4-2 4-4V36c0-5-2-9-8-12v-8", "M20 36h24v11H20z", "M26 41h12"], /\b(soy sauce|tamari|worcestershire|fish sauce|oyster sauce|hoisin|mustard|mayonnaise|mayo|miso|hot sauce|vanilla)\b/i],
];

/** Tools, by what a recipe's steps say. */
const TOOLS = [
  ["whisk", "Whisk", ["#c8d2d8", "#6e7a80"], ROUND, ["M50 10L38 24M53 13L41 27", "M38 24c-14 2-24 14-24 26 12 0 25-10 27-23z", "M38 25c-10 6-18 14-24 25M40 26c-6 10-14 18-26 24M39 25c-9 3-20 12-25 25"], /\b(whisk(ed|ing)?|beat(en|ing)?)\b/i],
  ["rollingpin", "Rolling pin", ["#e3be8e", "#94724a"], WIDE, ["M16 40l24-24 9 9-24 24z", "M18 43l-7 7c-3 2-6-2-4-4l7-7M43 18l7-7c3-2 6 2 4 4l-7 7", "M22 38l20-20"], /\b(roll(ed|ing)? (it |the |out)|rolling pin|knead(ed|ing)?)\b/i],
  ["knife", "Knife and board", ["#dcb98c", "#8f704a"], WIDE, ["M8 38h48v14H8z", "M12 32l28-14c6-2 8 4 6 8L18 33z", "M46 22l10-6M44 18l9-6 4 5", "M14 45h30M50 45a1.500 1.500 0 1 0 .1 0"], /\b(chop(ped|ping)?|slic(e|ed|ing)|dic(e|ed|ing)|minc(e|ed|ing)|cut)\b/i],
  ["pan", "Frying pan", ["#b6bcc2", "#62686e"], WIDE, ["M8 34c0-7 8-10 18-10s18 3 18 10-8 10-18 10S8 41 8 34z", "M12 34c0-4 6-6 14-6s14 2 14 6-6 6-14 6-14-2-14-6z", "M44 32l14-6c3-1 4 4 1 5l-15 6", "M20 18c-3-4 3-6 0-10M30 18c-3-4 3-6 0-10"], /\b(skillet|frying pan|saut[eé](ed|ing)?|sear(ed|ing)?|fry|fried|brown)\b/i],
  ["pot", "Pot", ["#e09a7c", "#94583e"], WIDE, ["M12 28h40v18c0 5-3 8-8 8H20c-5 0-8-3-8-8z", "M8 28h48M12 34H6v6h6M52 34h6v6h-6", "M18 24c4-6 24-6 28 0M32 19v-4M29 15h6"], /\b(simmer(ed|ing)?|boil(ed|ing)?|saucepan|pot|dutch oven|stockpot)\b/i],
  ["bowl", "Mixing bowl and spoon", ["#a9cbd2", "#5c7c84"], WIDE, ["M10 30h44c0 14-8 22-22 22S10 44 10 30z", "M6 30h52", "M34 30l12-20c3-4 8-1 6 3L42 30", "M18 38c3 5 7 7 12 8"], /\b(mix(ed|ing)?|stir(red|ring)?|combin(e|ed|ing)|toss(ed|ing)?|bowl|fold(ed|ing)?)\b/i],
  ["oven", "Oven glove", ["#e9a2a2", "#96585a"], TALL, ["M22 52V30c0-12 2-20 10-20s11 8 11 18v24z", "M22 38c-6-2-10-8-9-13 5-3 8 1 9 5", "M20 46h25v8H20z", "M28 18c2-3 6-3 8 0"], /\b(oven|bak(e|ed|ing)|roast(ed|ing)?|broil(ed|ing)?|preheat)\b/i],
  ["cup", "Measuring cup", ["#c6dcd6", "#66807a"], WIDE, ["M14 16h32l-3 36H18z", "M46 22c10-2 12 18-1 20", "M14 16l-5-3M18 28h8M19 36h6M19 44h8", "M17 34h27"], /\b(measur(e|ed|ing)|pour(ed|ing)?|cups?)\b/i],
];

const freeze = ([id, label, [light, dark], blob, lines, words]) =>
  Object.freeze({ id, label, wash: Object.freeze({ light, dark }), blob, lines: Object.freeze(lines), words });
const RULES = INGREDIENTS.map(freeze);
export const PANTRY = Object.freeze(RULES.filter(entry => entry.id));
export const TOOL_DRAWINGS = Object.freeze(TOOLS.map(freeze));

/** In nearly every recipe, so shown only when there's nothing more telling. */
const PLAIN = new Set(["salt", "oil", "sugar", "flour", "sauce"]);

/** The drawing for one ingredient's words, or null. */
export function pantryDrawing(text) {
  const name = String(text ?? "");
  const found = RULES.find(entry => entry.words.test(name));
  return found?.id ? found : null;
}

/** Up to `limit` drawings of what goes into a recipe, each once, in its
 * own order; the everyday ones come last. */
export function pantryFor(recipe, limit = 6) {
  const found = [];
  // The Cookbook's list has only the ingredients' names.
  for (const item of recipe?.ingredients ?? recipe?.ingredientNames ?? []) {
    const entry = pantryDrawing(typeof item === "string" ? item : item?.name || item?.text);
    if (entry && !found.includes(entry)) found.push(entry);
  }
  return [...found.filter(entry => !PLAIN.has(entry.id)), ...found.filter(entry => PLAIN.has(entry.id))].slice(0, limit);
}

/** Up to `limit` drawings of the tools a recipe's steps call for, in the order they come. */
export function toolsFor(recipe, limit = 4) {
  const found = [];
  for (const step of recipe?.steps ?? []) {
    const text = String(step?.text ?? step ?? "");
    for (const entry of TOOL_DRAWINGS) if (!found.includes(entry) && entry.words.test(text)) found.push(entry);
  }
  return found.slice(0, limit);
}
