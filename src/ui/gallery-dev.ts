// Dev-only entry for gallery.html: mounts the component gallery. Query: ?lang=en, ?scale=0.85
import { setLocale } from '../content/i18n';
import { mountGallery } from './Gallery';
import './kit/kit.css';
import './gallery.css';

const params = new URLSearchParams(location.search);
const lang = params.get('lang');
if (lang === 'ko' || lang === 'en') setLocale(lang);
const scale = Number(params.get('scale'));
if (scale > 0) document.documentElement.style.setProperty('--ui-scale', String(scale));

mountGallery(document.getElementById('app') as HTMLElement);
