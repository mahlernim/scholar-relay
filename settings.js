// Wire identities shared by the popup and the worker. Missing settings from
// older queues use all quiz types and the original immediate request.
export const QUIZ_TYPES = Object.freeze([1, 2, 3, 4]);
export function quizTypeExclusions(selected = QUIZ_TYPES) {
    if (!Array.isArray(selected) || !selected.length || new Set(selected).size !== selected.length ||
        !selected.every(code => QUIZ_TYPES.includes(code))) {
        throw Object.assign(new Error('Choose at least one valid question type.'), { code: 'INVALID_QUIZ_TYPES' });
    }
    return QUIZ_TYPES.filter(code => !selected.includes(code));
}

export const ARTIFACT_SETTING_TYPES = {
    generateAudio: 'audio', generateVideo: 'video', generateReport: 'report',
    generateQuiz: 'quiz', generateFlashcards: 'flashcards', generateInfographic: 'infographic',
    generateSlideDeck: 'slide_deck', generateMindMap: 'mind_map', generateDataTable: 'data_table',
};

export function selectedArtifacts(settings) {
    return Object.entries(ARTIFACT_SETTING_TYPES)
        .filter(([key]) => key === 'generateAudio' ? settings[key] !== false : !!settings[key])
        .map(([, type]) => type);
}

const DEFERRED_TYPES = new Set(['audio', 'video', 'report', 'quiz', 'flashcards', 'infographic', 'slide_deck']);
export function supportsLater(settings) {
    const selected = selectedArtifacts(settings);
    return selected.length > 0 && selected.every(type => DEFERRED_TYPES.has(type));
}

export const DEFAULT_SETTINGS = {
    // Audio
    generateAudio: true,
    audioFormat: 'deep_dive',   // 'deep_dive'|'brief'|'critique'|'debate'
    audioLength: 'long',        // 'short'|'default'|'long'
    language: 'en',
    audioPrompt: '',
    // Video
    generateVideo: false,
    videoFormat: 'explainer',   // 'explainer'|'brief'
    videoStyle: 'auto',        // 'auto'|'custom'|'classic'|'whiteboard'|'kawaii'|'anime'|'watercolor'|'retro_print'|'heritage'|'paper_craft'
    videoPrompt: '',
    videoStylePrompt: '',
    // Report
    generateReport: false,
    reportFormat: 'study_guide', // 'briefing_doc'|'study_guide'|'blog_post'|'custom'
    reportPrompt: '',
    // Quiz
    generateQuiz: false,
    quizQuantity: 'standard',    // 'fewer'|'standard'|'more'
    quizDifficulty: 'medium',      // 'easy'|'medium'|'hard'
    quizPrompt: '',
    quizQuestionTypes: QUIZ_TYPES,
    // Flashcards
    generateFlashcards: false,
    flashcardsQuantity: 'standard',
    flashcardsDifficulty: 'medium',
    flashcardsPrompt: '',
    // Infographic
    generateInfographic: true,
    infographicOrientation: 'landscape', // 'landscape'|'portrait'|'square'
    infographicDetail: 'standard',       // 'concise'|'standard'|'detailed'
    infographicStylePreset: 'auto',
    infographicNativeStyle: 'auto',
    infographicPrompt: '',
    // Slide deck
    generateSlideDeck: false,
    slideDeckFormat: 'detailed_deck',   // 'detailed_deck'|'presenter_slides'
    slideDeckLength: 'default',         // 'default'|'short'
    slideDeckPrompt: '',
    // Mind map
    generateMindMap: false,
    // Data table
    generateDataTable: false,
    dataTablePrompt: '',
    // UX
    notificationEnabled: true,
    chimeEnabled: true,
    autoOpenNotebook: true,
    useSourceTitleForNotebook: true,
    pageTextFallback: false,
    collectionId: '',
};
