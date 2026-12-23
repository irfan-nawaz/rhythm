import { RecipesView } from './recipes-view';

/** /food/recipes?recipe=<id> opens that recipe; ?new=1 starts a new one. */
export default async function RecipesPage({ searchParams }: { searchParams: Promise<{ recipe?: string | string[]; new?: string | string[] }> }) {
  const { recipe, new: fresh } = await searchParams;
  const id = typeof recipe === 'string' && /^[0-9a-f-]{36}$/i.test(recipe) ? recipe : null;
  return <RecipesView openId={id} openNew={fresh === '1'} />;
}
