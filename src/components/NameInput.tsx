type NameInputProps = { label: string; name: string; onRename: (name: string) => void; onClose: () => void };

export function NameInput({ label, name, onRename, onClose }: NameInputProps) {
    return (
        <input
            autoFocus
            className="name-input"
            aria-label={label}
            defaultValue={name}
            onFocus={(event) => event.target.select()}
            onKeyDown={(event) => {
                // Enter and Escape belong to the input method while it is composing.
                if (event.nativeEvent.isComposing || (event.key !== "Enter" && event.key !== "Escape")) return;
                event.preventDefault();
                if (event.key === "Escape") event.currentTarget.value = name;
                event.currentTarget.blur();
            }}
            onBlur={(event) => {
                const next = event.target.value.trim();
                onClose();
                if (next && next !== name) onRename(next);
            }}
        />
    );
}
