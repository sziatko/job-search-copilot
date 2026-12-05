import type { ChipColor } from '@/components/ui/tone';
import type { TagTone } from './types';

/** The chip colour of each tag tone: every place that shows a tag reads it. */
export const CHIP_TONE: Record<TagTone, ChipColor> = {
  GREY: 'grey',
  GREEN: 'green',
  AMBER: 'amber',
  RED: 'red',
  BLUE: 'blue',
  TEAL: 'teal',
  VIOLET: 'violet',
  PINK: 'pink',
  ORANGE: 'orange',
  LIME: 'lime',
};
