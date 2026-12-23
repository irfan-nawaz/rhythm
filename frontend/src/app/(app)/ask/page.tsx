import { AskView } from './ask-view';

/** /ask?about=fitness starts with things to try about your training: the link on Fitness. */
export default async function AskPage({ searchParams }: { searchParams: Promise<{ about?: string | string[] }> }) {
  return <AskView about={(await searchParams).about === 'fitness' ? 'fitness' : 'home'} />;
}
