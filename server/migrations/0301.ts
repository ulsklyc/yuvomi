// @ts-nocheck - eingefrorene Migration (append-only): Typen nachziehen hiesse den Text aendern.

export default {
    version: 301,
    description: 'recipes: nutrition per portion (#1327)',
    // Acht Werte je PORTION, abgetippt und nie aus Zutaten gerechnet
    // (docs/DECISIONS.md Abschnitt 8, #714). NULL heisst "nicht angegeben", 0
    // heisst "keines". Der Vorsatz `nutrition_` sagt, dass die Zahl zu einer
    // Portion gehoert und nicht zum Rezept. Die Portionen (`servings`) gibt es
    // seit 270. Bewacht wie dort: ein zweiter Lauf auf einer gedrifteten
    // Datenbank darf nicht scheitern.
    up(database) {
      const present = new Set(database.prepare('PRAGMA table_info(recipes)').all().map((c) => c.name));
      for (const column of [
        'nutrition_energy_kcal', 'nutrition_fat_g', 'nutrition_saturated_fat_g', 'nutrition_carbs_g',
        'nutrition_sugar_g', 'nutrition_protein_g', 'nutrition_salt_g', 'nutrition_fiber_g',
      ]) {
        if (!present.has(column)) {
          database.exec(`ALTER TABLE recipes ADD COLUMN ${column} REAL CHECK (${column} IS NULL OR ${column} >= 0)`);
        }
      }
    },
  };
