/* The Cookbook's spot drawings: one for each kind of dish, drawn as two
 * layers on a 180 × 120 box, a loose colour wash (a blob, at 55% in light
 * and 35% in dark) and ink lines (1.7 px, round ends), so dark mode can
 * change both. Each recipe gets one picked from its category and words
 * (cookbook.sys.mjs `pickDrawing`), and he can choose another from this
 * set. `words` match the recipe's category, keywords, title and first
 * ingredients; `weight` breaks ties toward the more specific drawing.
 * Pure data, so `browser/tests` checks every drawing in Node. */

// Two loose blob shapes the washes share, turned and nudged per drawing.
const BLOB_A = "M40 48c10-22 52-30 84-18s32 46 6 62-70 14-86-6-10-24-4-38z";
const BLOB_B = "M30 70c-6-24 20-44 56-42s70 12 66 40-34 40-70 38-46-14-52-36z";
const BLOB_C = "M28 60c0-26 30-40 62-38s62 16 62 40-30 38-62 38-62-14-62-40z";

/** [id, label, wash (light, dark), blob, ink paths, words, weight] */
const RAW = [
  ["bread", "Loaf of bread", ["#e8bd7a", "#a8834a"], BLOB_A,
    ["M36 86c-4-30 18-52 54-52s58 22 54 52z", "M36 86h108", "M60 54l10 14M82 46l10 16M104 50l10 14", "M24 96h132"],
    /\b(bread|loaf|sourdough|boule|brioche|challah|baguette|rye|bun|buns|rolls?)\b/i, 2],
  ["focaccia", "Focaccia", ["#e9cf7e", "#a8934a"], BLOB_B,
    ["M30 58c0-6 6-10 14-10h92c8 0 14 4 14 10v24c0 6-6 10-14 10H44c-8 0-14-4-14-10z", "M32 68c22 5 94 5 116 0",
      "M52 57a2 2 0 1 0 .1 0M76 55a2 2 0 1 0 .1 0M100 57a2 2 0 1 0 .1 0M124 55a2 2 0 1 0 .1 0M62 80a2 2 0 1 0 .1 0M88 82a2 2 0 1 0 .1 0M114 80a2 2 0 1 0 .1 0",
      "M116 44l22-18M124 38l-3-6M131 32l-3-6M125 38h7M132 32h7"],
    /\b(focaccia|flatbread|naan|pita|ciabatta|schiacciata|fougasse)\b/i, 3],
  ["pie", "Pie with a lattice", ["#efa08c", "#a8604e"], BLOB_B,
    ["M34 66c0-12 25-22 56-22s56 10 56 22c0 10-25 18-56 18S34 76 34 66z", "M52 52l60 30M74 46l54 28M60 82l40-38M88 86l38-34", "M34 66v6c0 14 24 24 56 24s56-10 56-24v-6"],
    /\b(pie|pies|galette|cobbler|crumble|crisp|pot pie|quiche)\b/i, 3],
  ["tart", "Tart", ["#f0c48a", "#a8834e"], BLOB_C,
    ["M30 64c0-10 27-16 60-16s60 6 60 16-27 16-60 16-60-6-60-16z", "M30 64v8c0 10 27 16 60 16s60-6 60-16v-8", "M40 60c4 4 8 4 12 0M60 56c4 4 8 4 12 0M84 54c4 4 8 4 12 0M108 56c4 4 8 4 12 0M128 60c4 4 8 4 12 0", "M70 66a6 6 0 1 0 .1 0M100 68a6 6 0 1 0 .1 0"],
    /\b(tart|tartlet|tarte|frangipane|lemon bars?|bars?)\b/i, 2],
  ["cake", "Layer cake", ["#f3b6c0", "#a8707a"], BLOB_A,
    ["M48 52h84v44H48z", "M48 74h84", "M48 52c8 6 14 6 20 0s14 6 22 0 14 6 20 0 14 6 22 0", "M90 52V36", "M90 36c-4-4-2-10 0-12 2 2 4 8 0 12z", "M36 100h108"],
    /\b(cake|cakes|sponge|torte|gateau|cheesecake|birthday|layer|tiramisu|frosting|buttercream)\b/i, 2],
  ["cupcake", "Muffin", ["#c9b2e0", "#7f6c96"], BLOB_C,
    ["M62 70h56l-8 30H70z", "M70 70l4 30M84 70v30M98 70l-2 30M110 70l-4 30", "M58 70c-6-16 6-28 18-26 4-12 24-12 28 0 12-2 24 10 18 26z", "M90 40c0-6 4-10 8-10"],
    /\b(muffins?|cupcakes?|scones?|madeleines?|financiers?)\b/i, 3],
  ["cookies", "Cookies", ["#e3b67e", "#a07a48"], BLOB_A,
    ["M74 64a30 30 0 1 0 .1 0", "M118 70a24 24 0 1 0 .1 0", "M64 54l4 2M80 70l3 3M70 78l4 1M114 62l3 2M124 78l3 1M86 52l2 4", "M40 100h110"],
    /\b(cookies?|biscuits?|shortbread|snickerdoodles?|macarons?|biscotti|gingersnaps?)\b/i, 3],
  ["brownies", "Brownies", ["#b98c6c", "#7a5a44"], BLOB_B,
    ["M40 56l40-10 40 10-40 10z", "M40 56v18l40 10 40-10V56", "M80 66v18", "M120 56l20-6v18l-20 6", "M52 52l4 2M92 50l3 2M66 58l4 1"],
    /\b(brownies?|blondies?|fudge|traybake|slices?)\b/i, 3],
  ["pancakes", "Stack of pancakes", ["#f0d79a", "#a8964e"], BLOB_C,
    ["M44 90c0-6 20-10 46-10s46 4 46 10-20 8-46 8-46-2-46-8z", "M48 80c0-6 18-9 42-9s42 3 42 9-18 8-42 8-42-2-42-8z", "M52 70c0-6 17-9 38-9s38 3 38 9-17 7-38 7-38-1-38-7z", "M78 62h24l-4 6h-16z", "M96 70c2 6 0 12-2 16"],
    /\b(pancakes?|crepes?|waffles?|hotcakes?|french toast|dutch baby)\b/i, 3],
  ["salad", "Salad bowl", ["#b9cf8a", "#7a8f4e"], BLOB_B,
    ["M30 58h120c0 28-26 44-60 44S30 86 30 58z", "M66 44a10 10 0 1 0 .1 0M92 36a12 12 0 1 0 .1 0M116 45a9 9 0 1 0 .1 0", "M80 40c6-12 16-16 26-12M120 34l14-14M126 40l16-8"],
    /\b(salad|slaw|coleslaw|greens|caesar|niçoise|nicoise|tabbouleh|panzanella|fattoush|bowl|bowls)\b/i, 2],
  ["soup", "Soup pot", ["#c7d99a", "#7f8f56"], BLOB_A,
    ["M40 56h100v30c0 10-10 16-20 16H60c-10 0-20-6-20-16z", "M34 56h112", "M40 64H28M140 64h12", "M70 46c-4-6 4-10 0-16M90 44c-4-6 4-10 0-16M110 46c-4-6 4-10 0-16"],
    /\b(soup|soups|broth|chowder|bisque|gazpacho|ramen|pho|minestrone|consomm[eé])\b/i, 3],
  ["stew", "Stew in a Dutch oven", ["#e0a37a", "#9a6a4a"], BLOB_C,
    ["M36 62h108v24c0 10-12 16-24 16H60c-12 0-24-6-24-16z", "M30 62h120", "M36 70H24M144 70h12", "M70 52c0-8 40-8 40 0", "M58 58c4-4 8-4 10 0M96 56c4-4 8-4 10 0M78 60c3-3 6-3 8 0"],
    /\b(stew|braise|braised|casserole|chili|chilli|ragu|ragù|goulash|tagine|daube|bourguignon|cassoulet)\b/i, 3],
  ["curry", "Curry and rice", ["#f2c26b", "#a88a3e"], BLOB_B,
    ["M30 66c0 18 26 30 60 30s60-12 60-30z", "M30 66h120", "M44 62c6-10 24-12 34-4M96 60c8-8 26-8 36 2", "M60 58l3-2M74 56l3 1M110 56l3-1M124 58l2 2", "M138 40l14-14"],
    /\b(curry|curries|korma|masala|dal|dhal|daal|vindaloo|biryani|tikka|rendang|massaman)\b/i, 3],
  ["pasta", "Pasta with a fork", ["#f0c98a", "#a88a54"], BLOB_A,
    ["M36 70c0 16 24 26 54 26s54-10 54-26z", "M36 70h108", "M52 66c8-14 20-14 28 0s20 14 28 0 20-14 28 0", "M60 62c6-8 14-8 20 0M100 62c6-8 14-8 20 0", "M140 30l-22 34M146 34l-22 34M134 26l-22 34"],
    /\b(pasta|spaghetti|penne|rigatoni|linguine|fettuccine|tagliatelle|pappardelle|lasagna|lasagne|mac and cheese|macaroni|gnocchi|orzo|carbonara|bolognese|ravioli)\b/i, 3],
  ["noodles", "Noodles and chopsticks", ["#e9b98a", "#a07a54"], BLOB_C,
    ["M34 64c0 20 24 32 56 32s56-12 56-32z", "M34 64h112", "M52 60c6-10 12-10 18 0s12 10 18 0 12-10 18 0 12-10 18 0", "M120 20l-30 40M134 22l-34 38"],
    /\b(noodles?|udon|soba|lo mein|chow mein|pad thai|stir[- ]fry|stir[- ]fried|yakisoba)\b/i, 3],
  ["rice", "Bowl of rice", ["#d9d3c0", "#8a8576"], BLOB_A,
    ["M38 68c0 18 24 28 52 28s52-10 52-28z", "M38 68h104", "M50 64c4-14 18-22 40-22s36 8 40 22", "M70 52l3 2M84 48l3 1M98 50l3 2M112 54l2 2M78 58l3 1M102 58l2 1", "M30 100h120"],
    /\b(rice|risotto|pilaf|pilau|paella|fried rice|congee|jollof|grain bowl)\b/i, 2],
  ["pizza", "Pizza", ["#f1a77e", "#a86a4e"], BLOB_B,
    ["M90 60a44 30 0 1 0 .1 0", "M90 60a36 24 0 1 0 .1 0", "M90 36v48M54 60h72M64 44l52 32M116 44l-52 32", "M74 52a4 4 0 1 0 .1 0M106 66a4 4 0 1 0 .1 0M100 48a4 4 0 1 0 .1 0"],
    /\b(pizza|pizzas|flatbread pizza|calzone|margherita)\b/i, 4],
  ["roast", "Roast chicken", ["#e8b27a", "#a07a4e"], BLOB_A,
    ["M50 70c0-22 18-34 40-34s40 12 40 34c0 12-18 20-40 20s-40-8-40-20z", "M128 58l14-8c4-2 8 4 4 8l-12 8", "M52 58l-14-8c-4-2-8 4-4 8l12 8", "M30 92c20 8 100 8 120 0", "M74 52c6-6 24-6 32 0"],
    /\b(roast|roasted|chicken|turkey|poultry|thighs?|drumsticks?|wings)\b/i, 1],
  ["steak", "Steak", ["#e39a8a", "#9a5e54"], BLOB_C,
    ["M44 60c4-16 30-22 56-18s42 14 38 28-26 22-52 20-46-14-42-30z", "M60 60c10 6 30 8 50 0", "M66 70c10 4 26 4 40-2", "M108 50a6 6 0 1 0 .1 0"],
    /\b(steak|beef|brisket|ribs?|pork|lamb|chops?|tenderloin|meatballs?|burgers?|sausages?)\b/i, 1],
  ["fish", "Fish", ["#9cc6d8", "#5e8494"], BLOB_B,
    ["M40 64c16-22 60-26 84 0-24 26-68 22-84 0z", "M124 64l22-16v32z", "M60 60a3 3 0 1 0 .1 0", "M76 52c4 8 4 16 0 24M92 50c4 9 4 19 0 28"],
    /\b(fish|salmon|cod|tuna|trout|halibut|sea bass|mackerel|snapper|haddock|sardines?|anchov(y|ies))\b/i, 3],
  ["shrimp", "Shrimp and shellfish", ["#f2a88c", "#a86c58"], BLOB_A,
    ["M60 50c20-16 56-10 60 18 2 16-14 26-30 22", "M66 58c14-8 34-4 40 12M72 68c10-4 20-2 26 6", "M90 90l-8 10M96 92l-2 12", "M60 50c-10-8-18-8-24 0M62 46c-6-10-14-14-22-12"],
    /\b(shrimp|prawns?|scallops?|mussels|clams|crab|lobster|oysters|seafood|calamari|squid)\b/i, 3],
  ["tacos", "Tacos", ["#f3cf7a", "#a89048"], BLOB_C,
    ["M40 86c0-30 18-46 40-46s40 16 40 46z", "M100 86c0-26 16-40 36-40", "M48 70c8-6 16-6 24 0s16 6 24 0", "M52 60l4-4M64 56l4-2M80 56l4 2", "M30 92h120"],
    /\b(tacos?|burritos?|quesadillas?|enchiladas?|fajitas?|nachos|tostadas?|tortillas?)\b/i, 3],
  ["sandwich", "Sandwich", ["#e8c58a", "#a08a58"], BLOB_B,
    ["M40 70l50-30 50 30z", "M40 70v8l50-30 50 30v-8", "M40 78l50 22 50-22", "M50 74c10 4 20-4 30 2s20-4 30 2 20-4 26 0"],
    /\b(sandwich|sandwiches|toastie|panini|wrap|wraps|sub|blt|club|grilled cheese|toast)\b/i, 3],
  ["eggs", "Eggs in a pan", ["#f6dc8a", "#a8954e"], BLOB_A,
    ["M40 64a40 26 0 1 0 80 0 40 26 0 1 0-80 0", "M120 64h34", "M64 62c4-10 18-10 22 0s-10 12-22 0z", "M92 66c4-10 18-10 22 0s-10 12-22 0z", "M74 62a4 4 0 1 0 .1 0M102 66a4 4 0 1 0 .1 0"],
    /\b(eggs?|omelet(te)?|frittata|shakshuka|scrambled|benedict|breakfast|brunch|huevos)\b/i, 2],
  ["dumplings", "Dumplings", ["#e5d2b4", "#958670"], BLOB_C,
    ["M40 76c0-18 16-28 30-28s30 10 30 28z", "M90 80c0-18 16-28 30-28s30 10 30 28z", "M50 56l4 6M60 50l2 6M70 48v6M80 50l-2 6M90 56l-4 6", "M100 60l4 6M110 54l2 6M120 52v6M130 54l-2 6M140 60l-4 6", "M30 90h120"],
    /\b(dumplings?|gyoza|potstickers?|wontons?|pierogi|momos?|bao|dim sum|samosas?|empanadas?)\b/i, 3],
  ["vegetables", "Vegetables", ["#a9cf8f", "#6a8f5a"], BLOB_A,
    ["M60 90c-8-20-4-40 10-50 14 10 18 30 10 50z", "M70 40c-2-10 2-16 8-20M70 40c-6-8-12-10-18-8", "M104 92c-14-6-20-20-14-32 10-6 26-2 32 10 4 10-6 22-18 22z", "M108 60c2-8 8-12 14-12"],
    /\b(vegetables?|veg|veggies|roasted vegetables|carrots?|squash|zucchini|courgettes?|cauliflower|broccoli|greens|beans|tofu|vegan|vegetarian|potatoes?)\b/i, 0],
  ["sauce", "Sauce and dip", ["#e08a6c", "#9a5a48"], BLOB_B,
    ["M54 60h72v22c0 10-14 16-36 16s-36-6-36-16z", "M54 60c0-6 16-10 36-10s36 4 36 10-16 8-36 8-36-2-36-8z", "M108 52l26-30", "M60 64c10 4 20-2 30 2s20-2 30 2"],
    /\b(sauce|dip|dressing|salsa|pesto|hummus|gravy|chutney|aioli|vinaigrette|guacamole|tzatziki|marinade)\b/i, 2],
  ["drink", "Drink", ["#9fd0c6", "#5e8f86"], BLOB_C,
    ["M64 34h52l-8 64H72z", "M66 50h48", "M100 30l12-14", "M80 62a5 5 0 1 0 .1 0M94 74a4 4 0 1 0 .1 0M84 84a3 3 0 1 0 .1 0", "M116 40a10 10 0 1 0 .1 0"],
    /\b(drinks?|cocktails?|mocktails?|lemonade|punch|spritz|sangria|margarita|tea|coffee|latte|cordial|syrup|smoothies?|shakes?|juice|chai)\b/i, 3],
  ["icecream", "Ice cream", ["#f4c3cf", "#a87a86"], BLOB_A,
    ["M70 58l20 44 20-44", "M76 70l18-8M80 80l14-6M84 90l8-4", "M66 58c-6-14 6-24 18-22 4-10 20-10 24 0 12-2 22 8 18 22z", "M86 36c0-6 4-10 8-10"],
    /\b(ice cream|gelato|sorbet|sherbet|semifreddo|popsicles?|frozen|granita|parfait|pudding|custard|mousse|panna cotta)\b/i, 3],
  ["preserves", "Jar of preserves", ["#d98ca2", "#965e6c"], BLOB_B,
    ["M62 44h56v8H62z", "M64 52c-6 6-8 14-8 24v14c0 6 6 10 14 10h40c8 0 14-4 14-10V76c0-10-2-18-8-24", "M68 70h44v18H68z", "M56 40c10-6 58-6 68 0"],
    /\b(jam|jams|jelly|marmalade|preserves?|pickles?|pickled|compote|curd|canning|ferment(ed)?|kimchi|sauerkraut|granola)\b/i, 3],
];

export const DRAWINGS = Object.freeze(RAW.map(([id, label, [light, dark], blob, lines, words, weight]) =>
  Object.freeze({ id, label, wash: Object.freeze({ light, dark }), blob, lines: Object.freeze(lines), words, weight })));

export const DRAWING_IDS = Object.freeze(DRAWINGS.map(drawing => drawing.id));

/** The drawing with `id`, or the loaf (every recipe gets one). */
export function drawing(id) {
  return DRAWINGS.find(entry => entry.id === id) ?? DRAWINGS.find(entry => entry.id === "bread");
}
