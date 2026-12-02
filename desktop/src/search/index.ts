// Universal search (search agent). Mount <UniversalSearch/> once in Shell; call openSearch() anywhere.
export { UniversalSearch } from './UniversalSearch';
export { SearchTrigger } from './SearchTrigger';
export { openSearch, closeSearch, toggleSearch } from './state';
export { revealBlock, installRevealListener, type RevealDetail } from './reveal';
