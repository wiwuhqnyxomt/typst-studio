import type React from 'react';
import { useState, useEffect, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { type EditorView, runScopeHandlers, type Panel } from '@codemirror/view';
import {
  SearchQuery,
  setSearchQuery,
  getSearchQuery,
  findNext,
  findPrevious,
  selectMatches,
  replaceNext,
  replaceAll,
  closeSearchPanel,
} from '@codemirror/search';
import './EditorSearchPanel.css';

/* -------------------------------------------------------------------------- */
/* Typst.app Vector Icons (Exact matches from vendor bundle)                  */
/* -------------------------------------------------------------------------- */

export const Svg16ChevronDown: React.FC<React.SVGProps<SVGSVGElement>> = (props) => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" {...props}>
    <path fill="currentColor" fillRule="evenodd" clipRule="evenodd" d="m7.558 11.22-5-5 .884-.883L8 9.895l4.558-4.558.884.884-5 5-.442.442z" />
  </svg>
);

export const Svg16ChevronUp: React.FC<React.SVGProps<SVGSVGElement>> = (props) => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" {...props}>
    <path fill="currentColor" fillRule="evenodd" clipRule="evenodd" d="m8.442 4.78 5 5-.884.883L8 6.105l-4.558 4.558-.884-.884 5-5L8 4.337z" />
  </svg>
);

export const Svg16AlignJustify: React.FC<React.SVGProps<SVGSVGElement>> = (props) => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" {...props}>
    <path d="M2 3.5H14M2 12.5H14M2 9.5H14M2 6.5H14" stroke="currentColor" strokeWidth="1.25" />
  </svg>
);

export const Svg16Capitalization: React.FC<React.SVGProps<SVGSVGElement>> = (props) => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" {...props}>
    <path d="M3.53451 11.397H2.42798L4.91431 4.48792H6.11867L8.605 11.397H7.49847L5.54517 5.74289H5.49119L3.53451 11.397ZM3.72006 8.6914H7.30955V9.56853H3.72006V8.6914Z" fill="currentColor" />
    <path d="M11.004 11.5122C10.6742 11.5122 10.3761 11.4512 10.1096 11.3292C9.84307 11.205 9.63189 11.0254 9.47605 10.7905C9.32246 10.5556 9.24567 10.2677 9.24567 9.92661C9.24567 9.63299 9.30213 9.39132 9.41506 9.2016C9.52799 9.01187 9.68045 8.86168 9.87243 8.751C10.0644 8.64033 10.279 8.55676 10.5161 8.5003C10.7533 8.44383 10.995 8.40092 11.2412 8.37156C11.5528 8.33542 11.8058 8.30606 12 8.28347C12.1943 8.25863 12.3354 8.2191 12.4235 8.16489C12.5116 8.11069 12.5557 8.0226 12.5557 7.90064V7.87692C12.5557 7.58104 12.4721 7.35179 12.305 7.18917C12.1401 7.02655 11.8939 6.94524 11.5664 6.94524C11.2253 6.94524 10.9566 7.02091 10.7601 7.17223C10.5658 7.3213 10.4314 7.48731 10.3569 7.67026L9.4049 7.45343C9.51783 7.13722 9.68271 6.882 9.89953 6.68776C10.1186 6.49126 10.3705 6.34897 10.655 6.26088C10.9396 6.17054 11.2389 6.12537 11.5528 6.12537C11.7606 6.12537 11.9808 6.15021 12.2135 6.1999C12.4484 6.24733 12.6675 6.33542 12.8707 6.46416C13.0763 6.5929 13.2445 6.77698 13.3755 7.01639C13.5065 7.25354 13.572 7.56184 13.572 7.94129V11.397H12.5828V10.6855H12.5421C12.4766 10.8165 12.3784 10.9452 12.2474 11.0717C12.1164 11.1982 11.9481 11.3032 11.7426 11.3868C11.537 11.4704 11.2908 11.5122 11.004 11.5122ZM11.2242 10.6991C11.5043 10.6991 11.7437 10.6437 11.9425 10.533C12.1435 10.4224 12.2959 10.2778 12.3998 10.0994C12.506 9.91871 12.5591 9.72559 12.5591 9.52006V8.84925C12.5229 8.88539 12.4529 8.91927 12.349 8.95089C12.2474 8.98025 12.131 9.00623 12 9.02881C11.869 9.04914 11.7414 9.06834 11.6172 9.08641C11.493 9.10222 11.3891 9.11577 11.3055 9.12706C11.109 9.15191 10.9295 9.19369 10.7668 9.25242C10.6065 9.31114 10.4777 9.39584 10.3806 9.50651C10.2858 9.61492 10.2383 9.75947 10.2383 9.94016C10.2383 10.1909 10.3309 10.3806 10.5161 10.5093C10.7013 10.6358 10.9374 10.6991 11.2242 10.6991Z" fill="currentColor" />
  </svg>
);

export const Svg16Whole: React.FC<React.SVGProps<SVGSVGElement>> = (props) => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" {...props}>
    <circle cx="5" cy="8" r="1" fill="currentColor" />
    <circle cx="8" cy="8" r="1" fill="currentColor" />
    <circle cx="11" cy="8" r="1" fill="currentColor" />
    <rect x="2.32489" y="4.26978" width="11.3502" height="7.46033" rx="1.375" stroke="currentColor" strokeWidth="1.25" />
  </svg>
);

export const Svg16Regex: React.FC<React.SVGProps<SVGSVGElement>> = (props) => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" {...props}>
    <path d="M7.61109 8.00007L8.38887 8.00007L8.58331 13L7.41665 13L7.61109 8.00007Z" fill="currentColor" />
    <path d="M8.44011 7.99993H7.55997L7.33994 3H8.66015L8.44011 7.99993Z" fill="currentColor" />
    <path d="M7.72498 7.72505L8.27495 8.27502L4.87695 11.948L4.052 11.123L7.72498 7.72505Z" fill="currentColor" />
    <path d="M8.31127 8.31111L7.68892 7.68876L11.0688 3.99768L12.0023 4.93121L8.31127 8.31111Z" fill="currentColor" />
    <path d="M7.99999 7.61103L7.99999 8.38881L3.00006 8.58325L3.00006 7.41659L7.99999 7.61103Z" fill="currentColor" />
    <path d="M8.00013 8.44002L8.00013 7.55988L13.0001 7.33984L13.0001 8.66006L8.00013 8.44002Z" fill="currentColor" />
    <path d="M7.72508 8.27515L8.27505 7.72518L11.948 11.1232L11.1231 11.9481L7.72508 8.27515Z" fill="currentColor" />
    <path d="M8.3112 7.68882L7.68885 8.31117L3.99777 4.93127L4.9313 3.99774L8.3112 7.68882Z" fill="currentColor" />
  </svg>
);

export const Svg16Replace: React.FC<React.SVGProps<SVGSVGElement>> = (props) => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" {...props}>
    <path d="M3.30652 10.6934C2.97676 10.6934 2.67862 10.6324 2.41211 10.5105C2.14559 10.3863 1.93441 10.2067 1.77857 9.97181C1.62498 9.73691 1.54819 9.44894 1.54819 9.10789C1.54819 8.81427 1.60465 8.57259 1.71758 8.38287C1.83051 8.19315 1.98297 8.04295 2.17495 7.93228C2.36693 7.82161 2.5815 7.73804 2.81866 7.68157C3.05581 7.62511 3.29748 7.58219 3.54367 7.55283C3.85536 7.51669 4.10832 7.48733 4.30257 7.46475C4.49681 7.4399 4.63797 7.40037 4.72606 7.34617C4.81414 7.29196 4.85818 7.20388 4.85818 7.08191V7.05819C4.85818 6.76232 4.77462 6.53307 4.60748 6.37045C4.4426 6.20783 4.19641 6.12652 3.86891 6.12652C3.52786 6.12652 3.25909 6.20218 3.06259 6.35351C2.86835 6.50258 2.73396 6.66858 2.65942 6.85153L1.70742 6.6347C1.82035 6.3185 1.98523 6.06328 2.20206 5.86903C2.42114 5.67254 2.67298 5.53024 2.95756 5.44216C3.24215 5.35181 3.54141 5.30664 3.85536 5.30664C4.06315 5.30664 4.28337 5.33149 4.516 5.38117C4.7509 5.42861 4.96999 5.51669 5.17326 5.64543C5.37879 5.77417 5.54706 5.95825 5.67806 6.19766C5.80906 6.43482 5.87456 6.74312 5.87456 7.12257V10.5782H4.88529V9.86678H4.84463C4.77913 9.99778 4.68088 10.1265 4.54988 10.253C4.41888 10.3795 4.25062 10.4845 4.04508 10.5681C3.83955 10.6516 3.59336 10.6934 3.30652 10.6934ZM3.52673 9.88033C3.8068 9.88033 4.04621 9.825 4.24497 9.71432C4.44599 9.60365 4.59844 9.4591 4.70234 9.28067C4.80849 9.09998 4.86157 8.90687 4.86157 8.70134V8.03053C4.82543 8.06667 4.75542 8.10054 4.65152 8.13216C4.54988 8.16153 4.43357 8.1875 4.30257 8.21009C4.17157 8.23041 4.04395 8.24961 3.91973 8.26768C3.79551 8.28349 3.69161 8.29704 3.60804 8.30834C3.41154 8.33318 3.23198 8.37497 3.06936 8.43369C2.909 8.49241 2.78026 8.57711 2.68314 8.68778C2.58828 8.7962 2.54085 8.94075 2.54085 9.12144C2.54085 9.37214 2.63345 9.56187 2.81866 9.69061C3.00386 9.81709 3.23989 9.88033 3.52673 9.88033Z" fill="currentColor" />
    <path d="M7 6L9 8L7 10" stroke="currentColor" strokeWidth="1.25" />
    <path d="M10.7471 10.5944V3.79436H11.7398V6.32112H11.7996C11.8572 6.21487 11.9402 6.09202 12.0486 5.95256C12.1571 5.81311 12.3076 5.69137 12.5002 5.58733C12.6928 5.48108 12.9473 5.42795 13.2639 5.42795C13.6756 5.42795 14.043 5.53199 14.3662 5.74006C14.6894 5.94814 14.9428 6.24807 15.1266 6.63987C15.3125 7.03166 15.4055 7.50315 15.4055 8.05432C15.4055 8.60549 15.3136 9.07808 15.1299 9.47209C14.9462 9.86389 14.6938 10.166 14.3729 10.3785C14.0519 10.5888 13.6855 10.694 13.2738 10.694C12.9639 10.694 12.7105 10.642 12.5135 10.5379C12.3187 10.4339 12.166 10.3121 12.0553 10.1727C11.9446 10.0332 11.8594 9.90927 11.7996 9.80081H11.7166V10.5944H10.7471ZM11.7199 8.04436C11.7199 8.40295 11.7719 8.71728 11.876 8.98733C11.98 9.25738 12.1305 9.46877 12.3275 9.62151C12.5245 9.77203 12.7658 9.84729 13.0514 9.84729C13.348 9.84729 13.5959 9.76871 13.7951 9.61155C13.9943 9.45217 14.1449 9.23635 14.2467 8.96409C14.3507 8.69182 14.4027 8.38525 14.4027 8.04436C14.4027 7.7079 14.3518 7.40575 14.25 7.13791C14.1504 6.87008 13.9999 6.65868 13.7984 6.50374C13.5992 6.34879 13.3502 6.27131 13.0514 6.27131C12.7636 6.27131 12.5201 6.34547 12.3209 6.49377C12.1239 6.64208 11.9745 6.84905 11.8727 7.11467C11.7708 7.3803 11.7199 7.69019 11.7199 8.04436Z" fill="currentColor" />
  </svg>
);

export const Svg16ReplaceAll: React.FC<React.SVGProps<SVGSVGElement>> = (props) => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" {...props}>
    <g clipPath="url(#clip0_repall)">
      <path d="M3.30652 7.12532C2.97676 7.12532 2.67862 7.06433 2.41211 6.94237C2.14559 6.81815 1.93441 6.63859 1.77857 6.40369C1.62498 6.16879 1.54819 5.88082 1.54819 5.53977C1.54819 5.24615 1.60465 5.00448 1.71758 4.81476C1.83051 4.62503 1.98297 4.47483 2.17495 4.36416C2.36693 4.25349 2.5815 4.16992 2.81866 4.11346C3.05581 4.05699 3.29748 4.01408 3.54367 3.98472C3.85536 3.94858 4.10832 3.91922 4.30257 3.89663C4.49681 3.87179 4.63797 3.83226 4.72606 3.77805C4.81414 3.72385 4.85818 3.63576 4.85818 3.51379V3.49008C4.85818 3.1942 4.77462 2.96495 4.60748 2.80233C4.4426 2.63971 4.19641 2.5584 3.86891 2.5584C3.52786 2.5584 3.25909 2.63407 3.06259 2.78539C2.86835 2.93446 2.73396 3.10047 2.65942 3.28342L1.70742 3.06659C1.82035 2.75038 1.98523 2.49516 2.20206 2.30092C2.42114 2.10442 2.67298 1.96213 2.95756 1.87404C3.24215 1.7837 3.54141 1.73853 3.85536 1.73853C4.06315 1.73853 4.28337 1.76337 4.516 1.81306C4.7509 1.86049 4.96999 1.94858 5.17326 2.07732C5.37879 2.20606 5.54706 2.39014 5.67806 2.62955C5.80906 2.8667 5.87456 3.175 5.87456 3.55445V7.01013H4.88529V6.29866H4.84463C4.77913 6.42966 4.68088 6.55841 4.54988 6.68489C4.41888 6.81137 4.25062 6.9164 4.04508 6.99996C3.83955 7.08353 3.59336 7.12532 3.30652 7.12532ZM3.52673 6.31222C3.8068 6.31222 4.04621 6.25688 4.24497 6.14621C4.44599 6.03554 4.59844 5.89098 4.70234 5.71255C4.80849 5.53187 4.86157 5.33875 4.86157 5.13322V4.46241C4.82543 4.49855 4.75542 4.53243 4.65152 4.56405C4.54988 4.59341 4.43357 4.61939 4.30257 4.64197C4.17157 4.6623 4.04395 4.6815 3.91973 4.69957C3.79551 4.71538 3.69161 4.72893 3.60804 4.74022C3.41154 4.76507 3.23198 4.80685 3.06936 4.86557C2.909 4.9243 2.78026 5.009 2.68314 5.11967C2.58828 5.22808 2.54085 5.37263 2.54085 5.55332C2.54085 5.80403 2.63345 5.99375 2.81866 6.12249C3.00386 6.24897 3.23989 6.31222 3.52673 6.31222Z" fill="currentColor" />
      <path d="M3.30652 14.3868C2.97676 14.3868 2.67862 14.3258 2.41211 14.2038C2.14559 14.0796 1.93441 13.9001 1.77857 13.6652C1.62498 13.4303 1.54819 13.1423 1.54819 12.8012C1.54819 12.5076 1.60465 12.266 1.71758 12.0762C1.83051 11.8865 1.98297 11.7363 2.17495 11.6256C2.36693 11.515 2.5815 11.4314 2.81866 11.3749C3.05581 11.3185 3.29748 11.2756 3.54367 11.2462C3.85536 11.2101 4.10832 11.1807 4.30257 11.1581C4.49681 11.1333 4.63797 11.0937 4.72606 11.0395C4.81414 10.9853 4.85818 10.8972 4.85818 10.7753V10.7516C4.85818 10.4557 4.77462 10.2264 4.60748 10.0638C4.4426 9.90119 4.19641 9.81988 3.86891 9.81988C3.52786 9.81988 3.25909 9.89554 3.06259 10.0469C2.86835 10.1959 2.73396 10.3619 2.65942 10.5449L1.70742 10.3281C1.82035 10.0119 1.98523 9.75663 2.20206 9.56239C2.42114 9.36589 2.67298 9.2236 2.95756 9.13552C3.24215 9.04517 3.54141 9 3.85536 9C4.06315 9 4.28337 9.02484 4.516 9.07453C4.7509 9.12196 4.96999 9.21005 5.17326 9.33879C5.37879 9.46753 5.54706 9.65161 5.67806 9.89102C5.80906 10.1282 5.87456 10.4365 5.87456 10.8159V14.2716H4.88529V13.5601H4.84463C4.77913 13.6911 4.68088 13.8199 4.54988 13.9464C4.41888 14.0728 4.25062 14.1779 4.04508 14.2614C3.83955 14.345 3.59336 14.3868 3.30652 14.3868ZM3.52673 13.5737C3.8068 13.5737 4.04621 13.5184 4.24497 13.4077C4.44599 13.297 4.59844 13.1525 4.70234 12.974C4.80849 12.7933 4.86157 12.6002 4.86157 12.3947V11.7239C4.82543 11.76 4.75542 11.7939 4.65152 11.8255C4.54988 11.8549 4.43357 11.8809 4.30257 11.9034C4.17157 11.9238 4.04395 11.943 3.91973 11.961C3.79551 11.9769 3.69161 11.9904 3.60804 12.0017C3.41154 12.0265 3.23198 12.0683 3.06936 12.127C2.909 12.1858 2.78026 12.2705 2.68314 12.3811C2.58828 12.4896 2.54085 12.6341 2.54085 12.8148C2.54085 13.0655 2.63345 13.2552 2.81866 13.384C3.00386 13.5104 3.23989 13.5737 3.52673 13.5737Z" fill="currentColor" />
      <path d="M7 2.43188L9 4.43188L7 6.43188" stroke="currentColor" strokeWidth="1.25" />
      <path d="M7 9.69336L9 11.6934L7 13.6934" stroke="currentColor" strokeWidth="1.25" />
      <path d="M10.7471 7V0.2H11.7398V2.72676H11.7996C11.8572 2.62051 11.9402 2.49766 12.0486 2.3582C12.1571 2.21875 12.3076 2.097 12.5002 1.99297C12.6928 1.88672 12.9473 1.83359 13.2639 1.83359C13.6756 1.83359 14.043 1.93763 14.3662 2.1457C14.6894 2.35378 14.9428 2.65371 15.1266 3.04551C15.3125 3.4373 15.4055 3.90879 15.4055 4.45996C15.4055 5.01113 15.3136 5.48372 15.1299 5.87773C14.9462 6.26953 14.6938 6.57168 14.3729 6.78418C14.0519 6.99447 13.6855 7.09961 13.2738 7.09961C12.9639 7.09961 12.7105 7.04759 12.5135 6.94355C12.3187 6.83952 12.166 6.71777 12.0553 6.57832C11.9446 6.43887 11.8594 6.31491 11.7996 6.20645H11.7166V7H10.7471ZM11.7199 4.45C11.7199 4.80859 11.7719 5.12292 11.876 5.39297C11.98 5.66302 12.1305 5.87441 12.3275 6.02715C12.5245 6.17767 12.7658 6.25293 13.0514 6.25293C13.348 6.25293 13.5959 6.17435 13.7951 6.01719C13.9943 5.85781 14.1449 5.64199 14.2467 5.36973C14.3507 5.09746 14.4027 4.79089 14.4027 4.45C14.4027 4.11354 14.3518 3.81139 14.25 3.54355C14.1504 3.27572 13.9999 3.06432 13.7984 2.90937C13.5992 2.75443 13.3502 2.67695 13.0514 2.67695C12.7636 2.67695 12.5201 2.75111 12.3209 2.89941C12.1239 3.04772 11.9745 3.25469 11.8727 3.52031C11.7708 3.78594 11.7199 4.09583 11.7199 4.45Z" fill="currentColor" />
      <path d="M10.7471 14.2866V7.48662H11.7398V10.0134H11.7996C11.8572 9.90713 11.9402 9.78428 12.0486 9.64482C12.1571 9.50537 12.3076 9.38363 12.5002 9.27959C12.6928 9.17334 12.9473 9.12021 13.2639 9.12021C13.6756 9.12021 14.043 9.22425 14.3662 9.43232C14.6894 9.6404 14.9428 9.94033 15.1266 10.3321C15.3125 10.7239 15.4055 11.1954 15.4055 11.7466C15.4055 12.2978 15.3136 12.7703 15.1299 13.1644C14.9462 13.5562 14.6938 13.8583 14.3729 14.0708C14.0519 14.2811 13.6855 14.3862 13.2738 14.3862C12.9639 14.3862 12.7105 14.3342 12.5135 14.2302C12.3187 14.1261 12.166 14.0044 12.0553 13.8649C11.9446 13.7255 11.8594 13.6015 11.7996 13.4931H11.7166V14.2866H10.7471ZM11.7199 11.7366C11.7199 12.0952 11.7719 12.4095 11.876 12.6796C11.98 12.9496 12.1305 13.161 12.3275 13.3138C12.5245 13.4643 12.7658 13.5396 13.0514 13.5396C13.348 13.5396 13.5959 13.461 13.7951 13.3038C13.9943 13.1444 14.1449 12.9286 14.2467 12.6563C14.3507 12.3841 14.4027 12.0775 14.4027 11.7366C14.4027 11.4002 14.3518 11.098 14.25 10.8302C14.1504 10.5623 13.9999 10.3509 13.7984 10.196C13.5992 10.041 13.3502 9.96357 13.0514 9.96357C12.7636 9.96357 12.5201 10.0377 12.3209 10.186C12.1239 10.3343 11.9745 10.5413 11.8727 10.8069C11.7708 11.0726 11.7199 11.3825 11.7199 11.7366Z" fill="currentColor" />
    </g>
    <defs>
      <clipPath id="clip0_repall">
        <rect width="16" height="16" fill="white" />
      </clipPath>
    </defs>
  </svg>
);

export const Svg16Close: React.FC<React.SVGProps<SVGSVGElement>> = (props) => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" {...props}>
    <path fillRule="evenodd" clipRule="evenodd" d="M8.00001 7.11609L12.1058 3.01025L12.9897 3.89414L8.88389 7.99998L12.9897 12.1058L12.1058 12.9897L8.00001 8.88386L3.89417 12.9897L3.01028 12.1058L7.11612 7.99998L3.01028 3.89414L3.89417 3.01025L8.00001 7.11609Z" fill="currentColor" />
  </svg>
);

/* -------------------------------------------------------------------------- */
/* Helper to retrieve selected text                                           */
/* -------------------------------------------------------------------------- */

function currentSelectionText(view: EditorView): string {
  const { from, to, empty } = view.state.selection.main;
  if (empty) return '';
  const text = view.state.sliceDoc(from, to);
  return text.length > 200 || text.includes('\n') ? '' : text;
}

/* -------------------------------------------------------------------------- */
/* EditorSearchPanel Component                                                */
/* -------------------------------------------------------------------------- */

export interface EditorSearchPanelProps {
  view: EditorView;
}

export const EditorSearchPanel: React.FC<EditorSearchPanelProps> = ({ view }) => {
  const existingQuery = getSearchQuery(view.state);
  const selectedText = currentSelectionText(view);

  const [search, setSearch] = useState(existingQuery.search || selectedText || '');
  const [replace, setReplace] = useState(existingQuery.replace || '');
  const [caseSensitive, setCaseSensitive] = useState(existingQuery.caseSensitive || false);
  const [useRegex, setUseRegex] = useState(existingQuery.regexp || false);
  const [wholeWord, setWholeWord] = useState(existingQuery.wholeWord || false);

  const searchInputRef = useRef<HTMLInputElement>(null);

  // Sync search query changes to CodeMirror state
  useEffect(() => {
    const query = new SearchQuery({
      search,
      replace,
      caseSensitive,
      regexp: useRegex,
      wholeWord,
    });
    view.dispatch({ effects: setSearchQuery.of(query) });
  }, [search, replace, caseSensitive, useRegex, wholeWord, view]);

  // Auto focus search field on mount
  useEffect(() => {
    if (searchInputRef.current) {
      searchInputRef.current.focus();
      searchInputRef.current.select();
    }
  }, []);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (runScopeHandlers(view, e.nativeEvent, 'search-panel')) {
      e.preventDefault();
      return;
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      closeSearchPanel(view);
    }
  };

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (e.shiftKey) {
        findPrevious(view);
      } else if (e.altKey) {
        selectMatches(view);
      } else {
        findNext(view);
      }
    }
  };

  const handleReplaceKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (e.altKey) {
        replaceAll(view);
      } else {
        replaceNext(view);
      }
    }
  };

  const isReadOnly = view.state.readOnly;

  return (
    <div className="cm-search-custom" onKeyDown={handleKeyDown}>
      {/* Row 1: Grouped [Find | v | ^ | =] + Grouped [Aa | ... | *] + Close button */}
      <div className="cm-search-row">
        <div className="cm-search-btn-group">
          <input
            ref={searchInputRef}
            className="cm-search-input"
            placeholder="Find"
            aria-label="Find"
            name="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={handleSearchKeyDown}
          />
          <button
            type="button"
            className="cm-search-btn"
            title="Next (Enter)"
            aria-label="Next"
            onClick={() => findNext(view)}
          >
            <Svg16ChevronDown />
          </button>
          <button
            type="button"
            className="cm-search-btn"
            title="Previous (Shift+Enter)"
            aria-label="Previous"
            onClick={() => findPrevious(view)}
          >
            <Svg16ChevronUp />
          </button>
          <button
            type="button"
            className="cm-search-btn"
            title="Select All (Alt+Enter)"
            aria-label="Select All"
            onClick={() => selectMatches(view)}
          >
            <Svg16AlignJustify />
          </button>
        </div>

        <div className="cm-search-btn-group">
          <button
            type="button"
            className={`cm-search-btn ${caseSensitive ? 'toggled' : ''}`}
            title="Case sensitive (Alt+C)"
            aria-label="Case sensitive"
            aria-pressed={caseSensitive}
            onClick={() => setCaseSensitive(!caseSensitive)}
          >
            <Svg16Capitalization />
          </button>
          <button
            type="button"
            className={`cm-search-btn ${wholeWord ? 'toggled' : ''}`}
            title="Whole word (Alt+W)"
            aria-label="Whole word"
            aria-pressed={wholeWord}
            onClick={() => setWholeWord(!wholeWord)}
          >
            <Svg16Whole />
          </button>
          <button
            type="button"
            className={`cm-search-btn ${useRegex ? 'toggled' : ''}`}
            title="Enable regular expressions (regex) (Alt+R)"
            aria-label="Enable regular expressions (regex)"
            aria-pressed={useRegex}
            onClick={() => setUseRegex(!useRegex)}
          >
            <Svg16Regex />
          </button>
        </div>

        {/* Standalone Close button aligned with row 1 */}
        <button
          type="button"
          name="close"
          className="cm-search-close-btn"
          aria-label="Close"
          title="Close (Escape)"
          onClick={() => closeSearchPanel(view)}
        >
          <Svg16Close />
        </button>
      </div>

      {/* Row 2: Grouped [Replace | a>b | a>b/a>b] */}
      {!isReadOnly && (
        <div className="cm-search-row">
          <div className="cm-search-btn-group">
            <input
              className="cm-search-input"
              placeholder="Replace"
              aria-label="Replace"
              name="replace"
              value={replace}
              onChange={(e) => setReplace(e.target.value)}
              onKeyDown={handleReplaceKeyDown}
            />
            <button
              type="button"
              className="cm-search-btn"
              title="Replace (Enter)"
              aria-label="Replace"
              onClick={() => replaceNext(view)}
            >
              <Svg16Replace />
            </button>
            <button
              type="button"
              className="cm-search-btn"
              title="Replace All (Alt+Enter)"
              aria-label="Replace All"
              onClick={() => replaceAll(view)}
            >
              <Svg16ReplaceAll />
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* CodeMirror Panel Factory                                                   */
/* -------------------------------------------------------------------------- */

export function createCustomSearchPanel(view: EditorView): Panel {
  const dom = document.createElement('div');
  dom.className = 'cm-search-custom-wrapper';
  const root: Root = createRoot(dom);
  root.render(<EditorSearchPanel view={view} />);

  return {
    dom,
    top: true,
    destroy() {
      setTimeout(() => root.unmount(), 0);
    },
  };
}
