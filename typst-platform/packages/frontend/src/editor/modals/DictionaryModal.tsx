import type React from 'react';
import { useState } from 'react';
import { Check, Edit2, Trash2, X } from 'lucide-react';
import { Modal } from '../../components/Modal.js';
import { Button } from '../../components/Button.js';
import './DictionaryModal.css';

export interface DictionaryModalProps {
  isOpen: boolean;
  onClose: () => void;
  words: string[];
  onUpdateWords: (newWords: string[]) => void;
}

const MAX_WORDS = 100;

export const DictionaryModal: React.FC<DictionaryModalProps> = ({
  isOpen,
  onClose,
  words,
  onUpdateWords,
}) => {
  const [newWord, setNewWord] = useState('');
  const [editing, setEditing] = useState<{ index: number; word: string } | null>(null);

  if (!isOpen) return null;

  const isFull = words.length >= MAX_WORDS;

  const isValidWord = (w: string) => {
    const trimmed = w.trim();
    return trimmed.length > 0 && !/\s/.test(trimmed) && !words.includes(trimmed.toLowerCase());
  };

  const handleAdd = () => {
    const trimmed = newWord.trim().toLowerCase();
    if (isValidWord(trimmed) && !isFull) {
      onUpdateWords([...words, trimmed]);
      setNewWord('');
    }
  };

  const handleSaveEdit = () => {
    if (!editing) return;
    const trimmed = editing.word.trim().toLowerCase();
    if (!trimmed || /\s/.test(trimmed)) return;
    // If not changed or valid
    if (trimmed === words[editing.index] || !words.includes(trimmed)) {
      const next = [...words];
      next[editing.index] = trimmed;
      onUpdateWords(next);
      setEditing(null);
    }
  };

  const handleRemove = (index: number) => {
    onUpdateWords(words.filter((_, i) => i !== index));
  };

  const handleClearAll = () => {
    onUpdateWords([]);
  };

  return (
    <Modal
      open={isOpen}
      onClose={onClose}
      title={`Personal Dictionary (${words.length}/${MAX_WORDS})`}
      width={460}
      footer={
        <div className="dict-modal-footer">
          <Button
            variant="secondary"
            disabled={words.length === 0}
            onClick={handleClearAll}
          >
            Clear All
          </Button>
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        </div>
      }
    >
      <div className="dict-modal-content">
        {/* Input row */}
        <div className="dict-input-row">
          <input
            type="text"
            className="dict-input-field"
            value={newWord}
            onChange={(e) => {
              if (!/\s/.test(e.target.value)) {
                setNewWord(e.target.value);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleAdd();
              }
            }}
            disabled={isFull}
            placeholder={isFull ? 'Your dictionary is full.' : 'Add a new word...'}
            autoFocus
          />
          <Button
            variant="secondary"
            disabled={!isValidWord(newWord) || isFull}
            onClick={handleAdd}
          >
            Add
          </Button>
        </div>

        {/* Word list */}
        <ul className="dict-word-list">
          {words.length === 0 && (
            <li className="dict-empty-state">
              No custom words added to your personal dictionary yet.
            </li>
          )}
          {words.map((w, idx) => (
            <li
              // biome-ignore lint/suspicious/noArrayIndexKey: the row being edited is tracked by its index, so the key matches the model.
              key={w + idx}
              className={`dict-word-row ${editing?.index === idx ? 'is-editing' : ''}`}
            >
              {editing?.index === idx ? (
                <>
                  <input
                    type="text"
                    className="dict-inline-edit-input"
                    value={editing.word}
                    onChange={(e) => {
                      if (!/\s/.test(e.target.value)) {
                        setEditing({ index: idx, word: e.target.value });
                      }
                    }}
                    autoFocus
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') setEditing(null);
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleSaveEdit();
                      }
                    }}
                  />
                  <div className="dict-item-actions">
                    <button
                      type="button"
                      className="dict-action-btn"
                      title="Save"
                      onClick={handleSaveEdit}
                    >
                      <Check size={13} />
                    </button>
                    <button
                      type="button"
                      className="dict-action-btn"
                      title="Cancel"
                      onClick={() => setEditing(null)}
                    >
                      <X size={13} />
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <span className="dict-word-label">{w}</span>
                  <div className="dict-item-actions">
                    <button
                      type="button"
                      className="dict-action-btn"
                      title="Edit"
                      onClick={() => setEditing({ index: idx, word: w })}
                    >
                      <Edit2 size={12} />
                    </button>
                    <button
                      type="button"
                      className="dict-action-btn is-danger"
                      title="Remove"
                      onClick={() => handleRemove(idx)}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </>
              )}
            </li>
          ))}
        </ul>
      </div>
    </Modal>
  );
};
