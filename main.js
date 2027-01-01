// 配布用の Kagero.exe の入り口（pack.js が、これを最初に動くファイルにする）
import path from 'node:path';

process.env.ROOM_DATA ||= path.join(path.dirname(process.execPath), 'data'); // データは Kagero.exe の隣に置く。上書きで最新版にしても残る
// 画像を作るときは、同じ Kagero.exe が、小さなプログラムとして呼ばれる（picture.js）
await import(process.argv[1] && path.resolve(process.argv[1]) === path.join(import.meta.dirname, 'draw.js') ? './draw.js' : './desktop.js');
