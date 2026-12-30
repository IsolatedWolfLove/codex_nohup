import { createContext, useContext } from 'react';
import type { exampleFields } from '../practice/scenario';

// Only the isolated practice root provides examples. The live workspace
// (including a real-environment lesson) always gets the empty default.
export const PracticeFields = createContext<ReturnType<typeof exampleFields>>({});
export const usePracticeFields = () => useContext(PracticeFields);
