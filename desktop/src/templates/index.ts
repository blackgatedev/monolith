// Public surface of the templates feature (New gallery + Save as template).
//   <TemplateGallery/>                 mount once near the app root (also hosts the Save-as-template dialog)
//   openTemplateGallery({spaceId?, parentId?, initialCategory?})
//   openSaveAsTemplate(page)           from the page ••• menu
export { TemplateGallery } from './TemplateGallery';
export { openTemplateGallery, closeTemplateGallery, openSaveAsTemplate, closeSaveAsTemplate, createFromEntry, savePageAsTemplate } from './store';
