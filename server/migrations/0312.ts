export default {
    version: 312,
    description: 'recipes: group heading of an ingredient (#2822)',
    // Die Ueberschrift der Gruppe, die mit dieser Zutat BEGINNT ("Teig"), wie
    // Mealie sie an der ersten Zutat fuehrt. NULL heisst "hier beginnt keine
    // Gruppe", nicht "gehoert zu keiner". Nur der Abgleich mit der Rezeptquelle
    // schreibt sie. Bewacht wie 308: ein zweiter Lauf auf einer gedrifteten
    // Datenbank darf nicht scheitern.
    up(database: import('../authorize/index.ts').Database) {
      const columns = database.prepare('PRAGMA table_info(recipe_ingredients)').all() as { name: string }[];
      if (!columns.some((c) => c.name === 'group_title')) {
        database.exec('ALTER TABLE recipe_ingredients ADD COLUMN group_title TEXT');
      }
    },
  };
