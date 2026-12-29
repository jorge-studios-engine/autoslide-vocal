import { parseLyricsToBlocks } from '../engine/lyricsParser.js';

const now = Date.now();

export const DEMO_SONGS = [
  {
    id: 'demo-luz-da-manha',
    title: 'Luz da Manhã (Demo)',
    artist: 'Repertório de Ensaio',
    key: 'G',
    createdAt: now,
    updatedAt: now,
    blocks: parseLyricsToBlocks(`[V1]
Quando o silêncio envolve o lugar
E a madrugada começa a passar
Uma esperança renasce em mim
Abro meus olhos pra ver o novo dia

[P1]
Nada pode apagar essa voz
Que acende a chama dentro de nós

[C1]
Brilha a luz da manhã sobre o nosso caminho
Trazendo paz ao coração cansado
Não caminhamos jamais sozinhos
O tempo novo já foi anunciado

[V2]
Cada passo firme vai nos guiar
Mesmo que o vento tente soprar
Cantamos juntos em uma só canção
Com alegria e gratidão no peito

[C1]
Brilha a luz da manhã sobre o nosso caminho
Trazendo paz ao coração cansado
Não caminhamos jamais sozinhos
O tempo novo já foi anunciado

[B1]
Ergue a voz mais alto agora
Deixa o som atravessar o salão
Toda dúvida fica lá fora
Quando a música toca o coração`),
  },
  {
    id: 'demo-mar-de-calma',
    title: 'Mar de Calma (Demo)',
    artist: 'Repertório de Ensaio',
    key: 'D',
    createdAt: now,
    updatedAt: now,
    blocks: parseLyricsToBlocks(`[V1]
Entre as ondas altas da rotina
Procuro um porto onde descansar
O tempo corre feito brisa fina
Mas há uma força que me faz ficar

[C1]
É como um mar de calma em meio à tempestade
Um abrigo seguro para respirar
Tua presença traz tranquilidade
E me ensina de novo a confiar

[V2]
As nuvens passam e o céu se abre
A estrada inteira volta a iluminar
Cada promessa no peito cabe
E a esperança volta a cantar

[C1]
É como um mar de calma em meio à tempestade
Um abrigo seguro para respirar
Tua presença traz tranquilidade
E me ensina de novo a confiar`),
  },
];
