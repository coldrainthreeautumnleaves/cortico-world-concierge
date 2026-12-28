import { mountNotebook } from './panels/notebook.js';
import { mountSystem } from './panels/system.js';
import { mountMedia } from './panels/media.js';
import { mountVoice } from './panels/voice.js';
import { mountGame } from './panels/game.js';
import { mountProactive } from './panels/proactive.js';

export default {
  panels: {
    notebook: { mount: mountNotebook },
    system: { mount: mountSystem },
    media: { mount: mountMedia },
    voice: { mount: mountVoice },
    game: { mount: mountGame },
    proactive: { mount: mountProactive },
  },
};
