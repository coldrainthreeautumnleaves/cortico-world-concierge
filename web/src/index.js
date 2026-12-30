import { mountNotebook } from './panels/notebook.js';
import { mountMedia } from './panels/media.js';
import { mountVoice } from './panels/voice.js';
import { mountProactive } from './panels/proactive.js';

export default {
  panels: {
    notebook: { mount: mountNotebook },
    media: { mount: mountMedia },
    voice: { mount: mountVoice },
    proactive: { mount: mountProactive },
  },
};
