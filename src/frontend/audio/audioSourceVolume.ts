export function getAudioSourceVolumeTargetKeys(id: string, outputId: string | undefined, sourceKeys: string[]): string[] {
    if (outputId) {
        const outputKey = `${id}_${outputId}`
        return sourceKeys.includes(outputKey) ? [outputKey] : []
    }

    return sourceKeys.filter((key) => key === id || key.startsWith(`${id}_`))
}
